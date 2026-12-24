/**
 * `MockSpeechEngine` — text in, synthetic speech out, zero API keys.
 *
 * VOICE.md §1.4 lists it as "scripted or LLM-backed". It is LLM-backed: the deterministic
 * receptionist policy in `../../llm/mock/brain` drives it, so the mock does real tool
 * calling against the real `ToolExecutor` and books a real appointment. That is what makes
 * `PROVIDER_MODE=mock` a claim rather than a slogan.
 *
 * The three things it has to get right, because they are the things `/dev/call` exists to
 * verify before a line of Exotel code is written:
 *
 *   1. **Real turn boundaries from real audio.** The VAD runs on the caller's actual mic
 *      samples, so `onSpeechStopped` — which starts the turn-latency clock — fires from
 *      the same signal it will fire from in production.
 *   2. **Utterances with a real duration.** The synthesiser produces audio as long as the
 *      sentence takes to say, so there is genuinely something in flight for barge-in to
 *      cut off, and the 200 ms requirement means something.
 *   3. **Honest truncation.** `interrupt(playedMs)` drops the untransmitted tail of the
 *      assistant turn from the conversation history before the next turn is built, which
 *      is exactly the cascaded-engine mechanism in VOICE.md §5.1.
 *
 * The words themselves come from `pushText`, because there is no free offline ASR worth
 * shipping. `/dev/call` fills it from the browser's own speech recognition where the
 * browser has it, and from a text box where it does not.
 */

import { synthesizeSpeech } from '../../audio/synth'
import type { AudioFrame, SampleRate } from '../../audio/types'
import { mockLLM } from '../../llm/mock/brain'
import type { LLMMessage, LLMPart, LLMProvider } from '../../llm/types'
import { EnergyVad, type VadOptions } from '../vad'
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

/** Tool round trips inside one caller turn before the agent must say something. */
const MAX_TOOL_ROUNDS = 6
/** Audio is handed out in slices this long, the way a streaming TTS would. */
const EMIT_SLICE_MS = 200

export interface MockSpeechEngineOptions {
  readonly llm?: LLMProvider
  readonly vad?: VadOptions
  /** Artificial first-token delay, for latency experiments. Zero by default. */
  readonly firstTokenDelayMs?: number
  readonly now?: () => number
  /** Set true to make the next `start()` reject, for failure-ladder tests. */
  readonly failOnStart?: boolean
}

export class MockSpeechEngine implements SpeechEngine {
  readonly name = 'mock' as const

  constructor(private readonly options: MockSpeechEngineOptions = {}) {}

  async start(session: AgentSession): Promise<EngineHandle> {
    if (this.options.failOnStart === true) {
      throw new Error('MockSpeechEngine was configured to fail on start')
    }
    return Promise.resolve(new MockEngineHandle(session, this.options))
  }
}

class MockEngineHandle implements EngineHandle {
  private readonly llm: LLMProvider
  private readonly now: () => number
  private readonly startedAt: number
  private readonly vad: EnergyVad
  private readonly messages: LLMMessage[] = []
  private readonly turns: EngineTurn[] = []

  private audioOut: ((frame: AudioFrame) => void) | null = null
  private transcript: ((delta: TranscriptDelta) => void) | null = null
  private toolCall: ((call: EngineToolCall) => Promise<EngineToolResult>) | null = null
  private usageCb: ((usage: EngineUsage) => void) | null = null
  private speechStarted: (() => void) | null = null
  private speechStopped: (() => void) | null = null
  private turnEnd: (() => void) | null = null
  private errorCb: ((error: EngineError) => void) | null = null

  private turnSeq = 0
  /** The assistant utterance currently being played out, if any. */
  private speaking: { turnId: string; text: string; durationMs: number } | null = null
  private closed = false
  private generating = false

  constructor(
    private readonly session: AgentSession,
    private readonly options: MockSpeechEngineOptions,
  ) {
    this.llm = options.llm ?? mockLLM()
    this.now = options.now ?? ((): number => Date.now())
    this.startedAt = this.now()
    this.vad = new EnergyVad(options.vad)

    for (const turn of session.replay ?? []) {
      this.turns.push(turn)
      this.messages.push({
        role: turn.role === 'caller' ? 'user' : 'assistant',
        parts: [{ type: 'text', text: turn.text }],
      })
    }
  }

  private elapsedMs(): number {
    return this.now() - this.startedAt
  }

  /* ------------------------------------------------------------- callbacks */

  onAudioOut(cb: (frame: AudioFrame) => void): void {
    this.audioOut = cb
  }
  onTranscript(cb: (delta: TranscriptDelta) => void): void {
    this.transcript = cb
  }
  onToolCall(cb: (call: EngineToolCall) => Promise<EngineToolResult>): void {
    this.toolCall = cb
  }
  onUsage(cb: (usage: EngineUsage) => void): void {
    this.usageCb = cb
  }
  onSpeechStarted(cb: () => void): void {
    this.speechStarted = cb
  }
  onSpeechStopped(cb: () => void): void {
    this.speechStopped = cb
  }
  onTurnEnd(cb: () => void): void {
    this.turnEnd = cb
  }
  onError(cb: (error: EngineError) => void): void {
    this.errorCb = cb
  }

  /* ------------------------------------------------------------------ input */

  pushAudio(frame: AudioFrame): void {
    if (this.closed) return
    const event = this.vad.push(frame, this.elapsedMs())
    if (event === 'started') this.speechStarted?.()
    // `stopped` is what starts the turn-latency clock in apps/voice. It fires from the
    // caller's real samples even though the words arrive as text, so the number the
    // dev page prints is a real measurement of everything downstream of the endpointer.
    if (event === 'stopped') this.speechStopped?.()
  }

  greet(): void {
    if (this.closed) return
    void this.generate()
  }

  pushText(text: string): void {
    if (this.closed) return
    const trimmed = text.trim()
    if (trimmed.length === 0) return

    this.turnSeq += 1
    const turnId = `caller-${this.turnSeq}`
    this.transcript?.({
      turnId,
      role: 'caller',
      text: trimmed,
      isFinal: true,
      startedMs: this.elapsedMs(),
      endedMs: this.elapsedMs(),
    })
    this.turns.push({ role: 'caller', text: trimmed })
    this.messages.push({ role: 'user', parts: [{ type: 'text', text: trimmed }] })

    // The caller has finished their turn whether or not the VAD noticed — a typed line
    // has no audio to endpoint. Without this the latency clock never starts.
    if (!this.vad.isSpeaking) this.speechStopped?.()
    this.vad.reset()

    void this.generate()
  }

  /* ------------------------------------------------------------- generation */

  private async generate(): Promise<void> {
    if (this.generating) return
    this.generating = true
    try {
      const delay = this.options.firstTokenDelayMs ?? 0
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))

      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const reply = await this.llm.complete({
          system: this.session.systemPrompt,
          messages: this.messages,
          tools: this.session.tools,
        })

        this.usageCb?.({
          inputTokens: reply.usage.inputTokens,
          outputTokens: reply.usage.outputTokens,
          // The mock has a real cache in the sense that matters here: it re-sends the
          // same static prefix every turn, so reporting it as cached keeps the cost
          // arithmetic on the dev page honest about the shape, if not the price.
          cachedInputTokens: Math.round(reply.usage.inputTokens * 0.8),
          audioInputTokens: 0,
          audioOutputTokens: 0,
        })

        const assistantParts: LLMPart[] = []
        if (reply.text.length > 0) assistantParts.push({ type: 'text', text: reply.text })
        for (const call of reply.toolCalls) assistantParts.push(call)
        if (assistantParts.length > 0) {
          this.messages.push({ role: 'assistant', parts: assistantParts })
        }

        if (reply.toolCalls.length === 0) {
          if (reply.text.length > 0) this.speak(reply.text)
          this.turnEnd?.()
          return
        }

        const results: LLMPart[] = []
        for (const call of reply.toolCalls) {
          const handler = this.toolCall
          const result: EngineToolResult =
            handler === null
              ? { ok: false, code: 'INTERNAL', message: 'no tool executor', retryable: false }
              : await handler({ id: call.id, name: call.name, arguments: call.arguments })
          results.push({ type: 'tool_result', id: call.id, name: call.name, result })
        }
        this.messages.push({ role: 'user', parts: results })
      }

      // The model would not stop calling tools. Say something rather than nothing —
      // silence on a phone line is the one outcome with no recovery.
      this.speak('Let me get someone from the team to help you with that.')
      this.turnEnd?.()
    } catch (error: unknown) {
      this.errorCb?.({
        code: 'internal',
        message: error instanceof Error ? error.message : String(error),
        fatal: false,
      })
    } finally {
      this.generating = false
    }
  }

  /**
   * Emit an assistant utterance: transcript first, then audio in slices.
   *
   * Transcript before audio on purpose — apps/voice starts the turn-latency clock at
   * `onSpeechStopped` and stops it at the first byte written to the socket, and a
   * transcript that arrived after the audio would make the call detail screen show a
   * latency for a turn whose text is not there yet.
   */
  private speak(text: string): void {
    this.turnSeq += 1
    const turnId = `assistant-${this.turnSeq}`
    const startedMs = this.elapsedMs()

    const pcm = synthesizeSpeech(text, {
      sampleRate: this.session.engineSampleRate,
      speakingRate: this.session.speakingRate,
    })
    const durationMs = (pcm.length / this.session.engineSampleRate) * 1000

    this.speaking = { turnId, text, durationMs }
    this.turns.push({ role: 'assistant', text })
    this.vad.noteAgentSpeaking(startedMs)

    this.transcript?.({ turnId, role: 'assistant', text, isFinal: true, startedMs })
    this.emitSliced(pcm, startedMs)
  }

  private emitSliced(pcm: Int16Array, startedMs: number): void {
    const rate: SampleRate = this.session.engineSampleRate
    const sliceSamples = Math.max(1, Math.round((rate * EMIT_SLICE_MS) / 1000))
    for (let offset = 0; offset < pcm.length; offset += sliceSamples) {
      this.audioOut?.({
        pcm: pcm.slice(offset, Math.min(pcm.length, offset + sliceSamples)),
        sampleRate: rate,
        timestampMs: startedMs + (offset / rate) * 1000,
      })
    }
  }

  /* --------------------------------------------------------------- barge-in */

  /**
   * Truncate the assistant turn to what the caller actually heard.
   *
   * Word-aligned and rounded *down*: being pessimistic here means the model believes it
   * said slightly less than it did, which produces a harmless repetition. Being
   * optimistic produces the "as I mentioned" bug.
   */
  interrupt(playedMs: number): void {
    const current = this.speaking
    this.speaking = null
    this.vad.noteAgentSilent()
    if (current === null) return

    const fraction = current.durationMs === 0 ? 1 : Math.min(1, Math.max(0, playedMs / current.durationMs))
    const words = current.text.split(/\s+/).filter(Boolean)
    const kept = words.slice(0, Math.floor(words.length * fraction))
    const heard = kept.join(' ')

    // Rewrite history and the model's own context to match what was heard.
    for (let i = this.turns.length - 1; i >= 0; i -= 1) {
      const turn = this.turns[i]
      if (turn !== undefined && turn.role === 'assistant' && turn.text === current.text) {
        this.turns[i] = { role: 'assistant', text: heard }
        break
      }
    }
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      const message = this.messages[i]
      if (message === undefined || message.role !== 'assistant') continue
      const rewritten = message.parts.map((part) =>
        part.type === 'text' && part.text === current.text
          ? ({ type: 'text', text: heard } as LLMPart)
          : part,
      )
      this.messages[i] = { role: 'assistant', parts: rewritten }
      break
    }

    // Same turnId: the transcript buffer upserts, so the row ends up saying what the
    // caller heard rather than what the model composed.
    this.transcript?.({
      turnId: current.turnId,
      role: 'assistant',
      text: heard,
      isFinal: true,
      startedMs: this.elapsedMs() - playedMs,
      endedMs: this.elapsedMs(),
    })
  }

  /**
   * Out-of-band speech. Audible, and invisible to the model.
   *
   * Nothing is appended to `messages` or `turns`, which is the whole contract: a filler
   * that entered the context would teach the model to open every reply with "one moment".
   */
  async say(text: string): Promise<void> {
    if (this.closed) return
    const startedMs = this.elapsedMs()
    const pcm = synthesizeSpeech(text, {
      sampleRate: this.session.engineSampleRate,
      speakingRate: this.session.speakingRate,
    })
    this.vad.noteAgentSpeaking(startedMs)
    this.transcript?.({
      turnId: `filler-${startedMs}`,
      role: 'assistant',
      text,
      isFinal: true,
      startedMs,
    })
    this.emitSliced(pcm, startedMs)
    return Promise.resolve()
  }

  history(): readonly EngineTurn[] {
    return this.turns
  }

  async close(): Promise<void> {
    this.closed = true
    this.speaking = null
    return Promise.resolve()
  }
}
