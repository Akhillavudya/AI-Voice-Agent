/**
 * `RealtimeS2SEngine` — OpenAI Realtime over one WebSocket. The v1 default (ADR-004).
 *
 * The model does VAD, endpointing, barge-in detection and tool calling internally, which
 * collapses four components into one and removes the hardest engineering problem
 * (turn-taking) from our scope. What is left here is protocol plumbing and three things
 * that are genuinely ours:
 *
 *   - **Prompt caching.** `instructions` and `tools` are sent once, in one
 *     `session.update`, and never touched again. A changed prefix mid-call throws the
 *     cache away, and on a nine-minute conversation that is the difference between
 *     $0.11/min and $0.46/min (MASTER-PLAN 6.3).
 *   - **Context trimming.** Every turn re-processes a growing conversation. Past a
 *     threshold the oldest items are deleted and folded into a running summary, so cost
 *     and first-token latency stop climbing through the call.
 *   - **Truncation on barge-in.** `interrupt(playedMs)` sends
 *     `conversation.item.truncate` with the audio offset the caller actually heard. This
 *     is VOICE.md §5.1 and it is the one step people skip.
 *
 * Reconnection is *not* handled here. The engine reports `connection_lost` and stops;
 * `apps/voice` owns the failure ladder, because only it knows whether hold audio is
 * playing, how many strikes this call has had, and where the escalation number is.
 */

import { encodeBase64, bytesFromPcm16, pcm16FromBytes, decodeBase64 } from '../../audio/pcm'
import type { AudioFrame } from '../../audio/types'
import { ContextTrimmer, type TrimmerOptions } from './context'
import {
  DEFAULT_TURN_DETECTION,
  REALTIME_SAMPLE_RATE,
  REALTIME_URL,
  appendAudio,
  cancelResponse,
  createAssistantText,
  createResponse,
  createUserText,
  functionCallOutput,
  outOfBandSpeech,
  parseServerEvent,
  sessionUpdate,
  truncateItem,
  type TurnDetectionConfig,
} from './protocol'
import { nodeSocketFactory, type RealtimeSocket, type RealtimeSocketFactory } from './socket'
import type {
  AgentSession,
  EngineError,
  EngineHandle,
  EngineToolCall,
  EngineToolResult,
  EngineTurn,
  EngineUsage,
  SpeechEngine,
  TranscriptDelta,
} from '../types'

export interface RealtimeEngineOptions {
  readonly apiKey: string
  readonly model?: string
  readonly url?: string
  readonly temperature?: number
  readonly turnDetection?: TurnDetectionConfig
  readonly transcriptionModel?: string
  readonly trimmer?: TrimmerOptions
  /** Seconds to wait for `session.created` before giving up. */
  readonly connectTimeoutMs?: number
  readonly socketFactory?: RealtimeSocketFactory
  readonly now?: () => number
}

export class RealtimeS2SEngine implements SpeechEngine {
  readonly name = 'realtime' as const

  constructor(private readonly options: RealtimeEngineOptions) {}

  async start(session: AgentSession): Promise<EngineHandle> {
    const handle = new RealtimeHandle(session, this.options)
    await handle.connect()
    return handle
  }
}

interface PendingCall {
  readonly callId: string
  name: string
  args: string
}

class RealtimeHandle implements EngineHandle {
  private readonly now: () => number
  private readonly startedAt: number
  private readonly trimmer: ContextTrimmer
  private socket: RealtimeSocket | null = null
  private readonly turns: EngineTurn[] = []

  private audioOut: ((frame: AudioFrame) => void) | null = null
  private transcriptCb: ((delta: TranscriptDelta) => void) | null = null
  private toolCb: ((call: EngineToolCall) => Promise<EngineToolResult>) | null = null
  private usageCb: ((usage: EngineUsage) => void) | null = null
  private speechStartedCb: (() => void) | null = null
  private speechStoppedCb: (() => void) | null = null
  private turnEndCb: (() => void) | null = null
  private errorCb: ((error: EngineError) => void) | null = null

  /** The assistant item currently producing audio. Truncation targets it. */
  private speakingItemId: string | null = null
  private assistantText = new Map<string, string>()
  private readonly pendingCalls = new Map<string, PendingCall>()
  /** Items produced by an out-of-band `say()`. Never enter history or the transcript row. */
  private readonly outOfBandResponses = new Set<string>()
  private closed = false

  constructor(
    private readonly session: AgentSession,
    private readonly options: RealtimeEngineOptions,
  ) {
    this.now = options.now ?? ((): number => Date.now())
    this.startedAt = this.now()
    this.trimmer = new ContextTrimmer(options.trimmer)
  }

  private elapsedMs(): number {
    return this.now() - this.startedAt
  }

  private send(payload: string): void {
    this.socket?.send(payload)
  }

  /* -------------------------------------------------------------- connect */

  async connect(): Promise<void> {
    const model = this.options.model ?? 'gpt-realtime-mini'
    const url = `${this.options.url ?? REALTIME_URL}?model=${encodeURIComponent(model)}`
    const factory = this.options.socketFactory ?? nodeSocketFactory()

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timeout = setTimeout(() => {
        if (settled) return
        settled = true
        reject(new Error(`realtime connect timed out after ${this.options.connectTimeoutMs ?? 5000}ms`))
      }, this.options.connectTimeoutMs ?? 5_000)

      this.socket = factory(
        url,
        {
          Authorization: `Bearer ${this.options.apiKey}`,
          'OpenAI-Beta': 'realtime=v1',
        },
        {
          onOpen: () => {
            this.configure()
            if (settled) return
            settled = true
            clearTimeout(timeout)
            resolve()
          },
          onMessage: (data) => this.handleMessage(data),
          onClose: (code, reason) => {
            if (!settled) {
              settled = true
              clearTimeout(timeout)
              reject(new Error(`realtime socket closed before it opened: ${code} ${reason}`))
              return
            }
            if (this.closed) return
            // Level 3 of the ladder. apps/voice decides what to do about it.
            this.errorCb?.({
              code: 'connection_lost',
              message: `realtime socket closed: ${code} ${reason}`,
              fatal: code === 4401 || code === 4403,
            })
          },
          onError: (error) => {
            if (!settled) {
              settled = true
              clearTimeout(timeout)
              reject(error)
              return
            }
            this.errorCb?.({ code: 'connection_failed', message: error.message, fatal: false })
          },
        },
      )
    })
  }

  /**
   * The one `session.update`, plus the replayed history a reconnect brings with it.
   *
   * The replay is three turns, not the whole conversation: enough for continuity, and
   * bounded so a flapping connection cannot re-send a nine-minute context repeatedly
   * (VOICE.md §7.1).
   */
  private configure(): void {
    this.send(
      sessionUpdate({
        instructions: this.buildInstructions(),
        voice: this.session.voiceId,
        tools: this.session.tools,
        ...(this.options.temperature === undefined ? {} : { temperature: this.options.temperature }),
        turnDetection: this.options.turnDetection ?? DEFAULT_TURN_DETECTION,
        ...(this.options.transcriptionModel === undefined
          ? {}
          : { transcriptionModel: this.options.transcriptionModel }),
      }),
    )

    for (const turn of this.session.replay ?? []) {
      this.turns.push(turn)
      this.send(turn.role === 'caller' ? createUserText(turn.text) : createAssistantText(turn.text))
    }
  }

  /**
   * The static prefix: the assembled system prompt, plus the running summary of anything
   * already trimmed out of the conversation.
   *
   * The summary is in the prefix rather than as a conversation item on purpose. It is
   * written once, at connect, and never mutated during the session — a summary that grew
   * mid-call would invalidate the cache on every turn, which is the cost it exists to
   * avoid.
   */
  private buildInstructions(): string {
    const summary = this.session.summary
    if (summary === undefined || summary === null || summary.length === 0) {
      return this.session.systemPrompt
    }
    return `${this.session.systemPrompt}\n\n[EARLIER IN THIS CALL]\n${summary}`
  }

  /* --------------------------------------------------------------- events */

  private handleMessage(raw: string): void {
    const event = parseServerEvent(raw)
    if (event === null) return

    switch (event.type) {
      case 'error': {
        const code = event.error?.code ?? ''
        this.errorCb?.({
          code:
            code === 'invalid_api_key' || code === 'insufficient_quota'
              ? 'auth'
              : code === 'rate_limit_exceeded'
                ? 'rate_limited'
                : 'protocol',
          message: event.error?.message ?? 'realtime error',
          fatal: code === 'invalid_api_key',
        })
        return
      }

      case 'input_audio_buffer.speech_started':
        this.speechStartedCb?.()
        return

      case 'input_audio_buffer.speech_stopped':
        // The turn-latency clock starts here. Everything after this until the first
        // outbound byte is the number in VOICE.md §6.
        this.speechStoppedCb?.()
        return

      case 'conversation.item.input_audio_transcription.completed': {
        const text = event.transcript ?? ''
        if (text.trim().length === 0) return
        this.turns.push({ role: 'caller', text })
        this.trimmer.note(event.item_id ?? '', 'caller', text)
        this.transcriptCb?.({
          turnId: event.item_id ?? `caller-${this.elapsedMs()}`,
          role: 'caller',
          text,
          isFinal: true,
          startedMs: this.elapsedMs(),
          endedMs: this.elapsedMs(),
        })
        return
      }

      case 'response.created': {
        const id = event.response?.id
        // An out-of-band response carries no conversation; mark it so its transcript and
        // its audio never become a turn.
        if (id !== undefined && this.pendingOutOfBand) {
          this.outOfBandResponses.add(id)
          this.pendingOutOfBand = false
        }
        return
      }

      case 'response.audio.delta': {
        if (event.delta === undefined) return
        if (event.item_id !== undefined) this.speakingItemId = event.item_id
        this.audioOut?.({
          pcm: pcm16FromBytes(decodeBase64(event.delta)),
          sampleRate: REALTIME_SAMPLE_RATE,
          timestampMs: this.elapsedMs(),
        })
        return
      }

      case 'response.audio_transcript.delta': {
        const itemId = event.item_id
        if (itemId === undefined || event.delta === undefined) return
        this.assistantText.set(itemId, (this.assistantText.get(itemId) ?? '') + event.delta)
        return
      }

      case 'response.audio_transcript.done': {
        const itemId = event.item_id
        if (itemId === undefined) return
        const text = event.transcript ?? this.assistantText.get(itemId) ?? ''
        this.assistantText.set(itemId, text)
        if (this.isOutOfBand(event.response_id)) {
          // A filler is spoken and then forgotten. Not a turn, not a transcript row.
          return
        }
        this.turns.push({ role: 'assistant', text })
        this.trimmer.note(itemId, 'assistant', text)
        this.transcriptCb?.({
          turnId: itemId,
          role: 'assistant',
          text,
          isFinal: true,
          startedMs: this.elapsedMs(),
        })
        return
      }

      case 'response.function_call_arguments.done': {
        const callId = event.call_id
        if (callId === undefined) return
        this.pendingCalls.set(callId, {
          callId,
          name: event.name ?? this.pendingCalls.get(callId)?.name ?? '',
          args: event.arguments ?? '',
        })
        return
      }

      case 'response.done': {
        this.reportUsage(event.response?.usage)
        void this.settleToolCalls(event)
        return
      }

      default:
        return
    }
  }

  private pendingOutOfBand = false

  private isOutOfBand(responseId: string | undefined): boolean {
    return responseId !== undefined && this.outOfBandResponses.has(responseId)
  }

  private reportUsage(usage: unknown): void {
    if (usage === null || typeof usage !== 'object') return
    const record = usage as {
      input_tokens?: number
      output_tokens?: number
      input_token_details?: { cached_tokens?: number; audio_tokens?: number }
      output_token_details?: { audio_tokens?: number }
    }
    this.usageCb?.({
      inputTokens: record.input_tokens ?? 0,
      outputTokens: record.output_tokens ?? 0,
      cachedInputTokens: record.input_token_details?.cached_tokens ?? 0,
      audioInputTokens: record.input_token_details?.audio_tokens ?? 0,
      audioOutputTokens: record.output_token_details?.audio_tokens ?? 0,
    })
  }

  /**
   * Run every tool the response asked for, feed the results back, and ask for the reply.
   *
   * Results go back as `function_call_output` items and then one `response.create`. One,
   * not one per tool: a `response.create` per result makes the model answer the first
   * tool before it has seen the rest, which on a booking flow means it reads back a price
   * before it knows the time.
   */
  private async settleToolCalls(event: ReturnType<typeof parseServerEvent>): Promise<void> {
    const outputs = event?.response?.output ?? []
    const calls = outputs.filter((item) => item.type === 'function_call')
    if (calls.length === 0) {
      if (!this.isOutOfBand(event?.response?.id)) this.turnEndCb?.()
      return
    }

    for (const call of calls) {
      const callId = call.call_id
      if (callId === undefined) continue
      const pending = this.pendingCalls.get(callId)
      this.pendingCalls.delete(callId)
      const rawArgs = call.arguments ?? pending?.args ?? '{}'
      let parsedArgs: unknown
      try {
        parsedArgs = JSON.parse(rawArgs)
      } catch {
        parsedArgs = {}
      }

      const handler = this.toolCb
      const result: EngineToolResult =
        handler === null
          ? { ok: false, code: 'INTERNAL', message: 'no tool executor', retryable: false }
          : await handler({
              id: callId,
              name: call.name ?? pending?.name ?? '',
              arguments: parsedArgs,
            })

      this.send(functionCallOutput(callId, result))
    }

    this.send(createResponse())
    this.trimIfNeeded()
  }

  /**
   * Delete the oldest conversation items once the context has grown past the threshold.
   *
   * Deleting invalidates the cached prefix from that point, which costs one uncached
   * turn. Not deleting costs a growing prefix on *every* remaining turn. Past a dozen
   * turns the trade is not close.
   */
  private trimIfNeeded(): void {
    for (const itemId of this.trimmer.itemsToDrop()) {
      this.send(JSON.stringify({ type: 'conversation.item.delete', item_id: itemId }))
    }
  }

  /* ---------------------------------------------------------------- input */

  pushAudio(frame: AudioFrame): void {
    if (this.closed) return
    this.send(appendAudio(encodeBase64(bytesFromPcm16(frame.pcm))))
  }

  greet(): void {
    if (this.closed) return
    // No conversation item, just a response: the model opens from the instructions alone.
    this.send(createResponse())
  }

  pushText(text: string): void {
    if (this.closed || text.trim().length === 0) return
    this.turns.push({ role: 'caller', text })
    this.send(createUserText(text))
    this.send(createResponse())
  }

  /* -------------------------------------------------------------- barge-in */

  interrupt(playedMs: number): void {
    // Cancel whatever is still being generated, then tell the model how much of what it
    // already produced the caller actually heard. Both, in that order: cancelling alone
    // leaves the full sentence in context, truncating alone lets more audio arrive.
    this.send(cancelResponse())
    const itemId = this.speakingItemId
    this.speakingItemId = null
    if (itemId === null) return
    this.send(truncateItem(itemId, playedMs))

    // Keep our own copy of history in step with what the server now believes.
    const spoken = this.assistantText.get(itemId)
    if (spoken === undefined) return
    const words = spoken.split(/\s+/).filter(Boolean)
    const heard = words.slice(0, Math.floor(words.length * this.heardFraction(playedMs, spoken))).join(' ')
    for (let i = this.turns.length - 1; i >= 0; i -= 1) {
      if (this.turns[i]?.role === 'assistant' && this.turns[i]?.text === spoken) {
        this.turns[i] = { role: 'assistant', text: heard }
        break
      }
    }
    this.assistantText.set(itemId, heard)
    this.transcriptCb?.({
      turnId: itemId,
      role: 'assistant',
      text: heard,
      isFinal: true,
      startedMs: this.elapsedMs() - playedMs,
      endedMs: this.elapsedMs(),
    })
  }

  /**
   * How much of an utterance `playedMs` covers, estimated from its length in words.
   *
   * The server does the authoritative truncation from the audio offset; this is only for
   * our own transcript row, and it rounds down for the same reason everything else here
   * does.
   */
  private heardFraction(playedMs: number, text: string): number {
    const words = text.split(/\s+/).filter(Boolean).length
    if (words === 0) return 0
    const estimatedMs = (words / 2.8) * 1000
    return Math.min(1, Math.max(0, playedMs / estimatedMs))
  }

  async say(text: string): Promise<void> {
    if (this.closed) return
    this.pendingOutOfBand = true
    this.send(outOfBandSpeech(text))
    return Promise.resolve()
  }

  history(): readonly EngineTurn[] {
    return this.turns
  }

  async close(): Promise<void> {
    this.closed = true
    this.socket?.close(1000, 'call ended')
    this.socket = null
    return Promise.resolve()
  }

  /* ------------------------------------------------------------ callbacks */

  onAudioOut(cb: (frame: AudioFrame) => void): void {
    this.audioOut = cb
  }
  onTranscript(cb: (delta: TranscriptDelta) => void): void {
    this.transcriptCb = cb
  }
  onToolCall(cb: (call: EngineToolCall) => Promise<EngineToolResult>): void {
    this.toolCb = cb
  }
  onUsage(cb: (usage: EngineUsage) => void): void {
    this.usageCb = cb
  }
  onSpeechStarted(cb: () => void): void {
    this.speechStartedCb = cb
  }
  onSpeechStopped(cb: () => void): void {
    this.speechStoppedCb = cb
  }
  onTurnEnd(cb: () => void): void {
    this.turnEndCb = cb
  }
  onError(cb: (error: EngineError) => void): void {
    this.errorCb = cb
  }
}
