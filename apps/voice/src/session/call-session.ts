/**
 * `CallSession` — one live call, from the media socket opening to the `calls` row closing.
 *
 * It owns the loop in MASTER-PLAN 3.1 and nothing else does:
 *
 * ```
 *   caller audio  -> decode -> jitter -> resample -> engine.pushAudio()
 *   engine audio  -> resample -> frame -> pace -> socket
 *   engine tool   -> ToolExecutor -> packages/core -> Postgres -> validated result
 *   engine text   -> transcript buffer -> flushed every 3 s
 *   on close      -> finalise the call row, release holds, record usage
 * ```
 *
 * Everything difficult about a voice agent lives in one of five places, and each is
 * delegated rather than inlined so it can be tested on its own: `MediaPipeline` (audio and
 * barge-in), `FailureLadder` (what to say when something breaks), `TranscriptBuffer`
 * (batched writes), `LatencyTracker` (the number in VOICE.md §6), and `ToolExecutor` (the
 * eight rules in AGENT.md §4). What is left here is sequencing, the state machine, and the
 * hard caps.
 */

import {
  ToolExecutor,
  openCallSession,
  type AgentDeps,
  type CallSession as AgentCallSession,
  type ToolResult,
} from '@nova/agent'
import {
  MAX_CALL_DURATION_MS,
  endCall as endCallRow,
  touchCall,
  transitionCall,
  type CallState,
  type E164,
} from '@nova/core'
import type { AudioFrame, SampleRate } from '@nova/providers/audio'
import { synthesizeSpeech } from '@nova/providers/audio'
import type {
  EngineHandle,
  EngineToolCall,
  EngineTurn,
  SpeechEngine,
} from '@nova/providers/speech'
import type { InboundEvent, MediaSessionRef, TelephonyProvider } from '@nova/providers/telephony'
import { MediaPipeline } from '../media/pipeline'
import type { Logger } from '../log'
import { CallStateTracker } from './state-machine'
import { FailureLadder, HOLD_LINE, REPLAY_TURNS, type LadderActions } from './failure-ladder'
import { LatencyTracker } from './latency'
import { TranscriptBuffer } from './transcript-buffer'
import { MediaEscalation } from './escalation'
import { loadFallbackAudio } from '../assets'

/** DTMF is a control channel and must keep working at every level of the ladder. */
const DTMF_ACTIONS: Readonly<Record<string, 'transfer' | 'voicemail'>> = {
  '1': 'transfer',
  '0': 'voicemail',
}

export interface CallSessionOptions {
  readonly deps: Omit<AgentDeps, 'escalation'>
  readonly engine: SpeechEngine
  readonly provider: TelephonyProvider
  readonly logger: Logger
  readonly businessId: string
  readonly callId: string
  readonly providerCallSid: string
  readonly from: E164
  readonly to: E164
  readonly voice: {
    readonly voiceId: string
    readonly speakingRate: number
    readonly language: string
    readonly escalationNumber: E164 | null
  }
  readonly send: (payload: string) => void
  readonly closeSocket: (code: number, reason: string) => void
  readonly engineSampleRate: SampleRate
  readonly maxCallSeconds: number
  readonly maxToolCalls: number
  readonly maxConsecutiveSameTool: number
  readonly toolTimeoutMs: number
  readonly fallbackEscalationNumber: E164 | null
  readonly knownCustomerName?: string | null
  readonly jitterMs?: number
  readonly leadMs?: number
  readonly now?: () => number
  /** Emitted for the `/dev/call` page's live panel. Nothing on a real call reads it. */
  readonly onObservable?: (event: ObservableEvent) => void
}

export type ObservableEvent =
  | { readonly kind: 'state'; readonly call: CallState; readonly media: string }
  | {
      readonly kind: 'transcript'
      readonly role: string
      readonly text: string
      readonly turnId: string
      readonly latencyMs: number | null
    }
  | {
      readonly kind: 'tool'
      readonly name: string
      readonly ok: boolean
      readonly durationMs: number
      readonly code: string | null
    }
  | { readonly kind: 'ladder'; readonly level: number; readonly action: string }
  | { readonly kind: 'barge_in'; readonly playedMs: number }
  | { readonly kind: 'latency'; readonly p50: number | null; readonly p95: number | null }

export class CallSession {
  private readonly options: CallSessionOptions
  private readonly now: () => number
  private readonly logger: Logger
  private readonly mediaRef: MediaSessionRef
  private readonly pipeline: MediaPipeline
  private readonly latency = new LatencyTracker()
  private readonly callState = new CallStateTracker('ringing')
  private readonly transcript: TranscriptBuffer
  private readonly ladder: FailureLadder
  private readonly escalation: MediaEscalation
  private readonly startedAt: number

  private agentSession: AgentCallSession | null = null
  private engineHandle: EngineHandle | null = null
  private executor: ToolExecutor | null = null
  private durationTimer: ReturnType<typeof setTimeout> | null = null
  private finished = false
  private endReason: string | null = null
  private transferredTo: E164 | null = null
  private tokensIn = 0
  private tokensOut = 0
  /** The assistant turn whose row is written but whose latency has not landed yet. */
  private awaitingLatencyTurnId: string | null = null

  constructor(options: CallSessionOptions) {
    this.options = options
    this.now = options.now ?? ((): number => Date.now())
    this.startedAt = this.now()
    this.logger = options.logger.child({
      call_id: options.callId,
      business_id: options.businessId,
      provider: options.provider.name,
    })

    this.mediaRef = {
      callId: options.callId,
      providerCallSid: options.providerCallSid,
      streamSid: null,
      from: options.from,
      to: options.to,
    }

    this.pipeline = new MediaPipeline({
      provider: options.provider,
      session: this.mediaRef,
      engineSampleRate: options.engineSampleRate,
      send: options.send,
      onFirstByte: () => this.handleFirstByte(),
      onDrained: () => this.emitState(),
      ...(options.jitterMs === undefined ? {} : { jitterMs: options.jitterMs }),
      ...(options.leadMs === undefined ? {} : { leadMs: options.leadMs }),
      now: this.now,
    })

    this.transcript = new TranscriptBuffer({
      repository: options.deps.transcripts,
      businessId: options.businessId,
      callId: options.callId,
      onError: (error) => this.logger.error('transcript flush failed', { error: String(error) }),
    })

    this.escalation = new MediaEscalation({
      provider: options.provider,
      providerCallSid: options.providerCallSid,
      escalationNumber: options.voice.escalationNumber,
      fallbackNumber: options.fallbackEscalationNumber,
      voicemailMessage: 'Please leave your name, number and message after the tone.',
      logger: this.logger,
      onTransferStarted: async (to, reason) => {
        this.transferredTo = to
        await this.moveTo('transferring')
        await this.finish('transferred', reason)
      },
      onVoicemailStarted: async (reason) => {
        await this.moveTo('voicemail')
        await this.finish('voicemail', reason)
      },
      onCallEnded: async (reason, closingLine) => {
        if (closingLine !== null) await this.engineHandle?.say(closingLine)
        await this.finish('ended', reason)
      },
    })

    this.ladder = new FailureLadder(this.ladderActions())
  }

  get state(): CallState {
    return this.callState.state
  }

  get latencySummary(): ReturnType<LatencyTracker['summary']> {
    return this.latency.summary()
  }

  /* ------------------------------------------------------------------ boot */

  /**
   * Loads the context, boots the engine, and moves the call to `greeting`.
   *
   * `openCallSession` is the same function the CLI and the eval harness call, so the
   * prompt this call runs on is the prompt the golden set was scored against. That is the
   * whole point of Phase 3 having been text-only.
   */
  async start(): Promise<void> {
    await this.moveTo('connecting')

    this.agentSession = await openCallSession(
      { ...this.options.deps, escalation: this.escalation },
      {
        businessId: this.options.businessId,
        callId: this.options.callId,
        callerPhone: this.options.from,
        now: new Date(this.now()),
        knownCustomerName: this.options.knownCustomerName ?? null,
      },
    )

    this.executor = new ToolExecutor(
      { ...this.options.deps, escalation: this.escalation },
      {
        businessId: this.options.businessId,
        callId: this.options.callId,
        callerPhone: this.options.from,
        profile: this.agentSession.profile,
        config: this.agentSession.config,
      },
      {
        timeoutMs: this.options.toolTimeoutMs,
        maxToolCalls: this.options.maxToolCalls,
        maxConsecutiveSameTool: this.options.maxConsecutiveSameTool,
        onFiller: () => {
          this.latency.noteFiller()
          void this.ladder.speakFiller()
        },
        onInvalidResult: (name, issues) =>
          this.logger.error('tool returned a result its own schema rejects', { name, issues }),
      },
    )

    this.transcript.start()
    await this.bootEngine([])
    this.armDurationCap()
    await this.moveTo('greeting')

    // The agent speaks first, and its first sentence carries the AI disclosure
    // (COMPLIANCE §2).
    this.engineHandle?.greet()
  }

  /**
   * Connects a speech engine and wires every callback.
   *
   * Called on start and again on reconnect (ladder level 3), which is why `replay` is a
   * parameter: three turns, no more.
   */
  private async bootEngine(replay: readonly EngineTurn[]): Promise<void> {
    const session = this.agentSession
    if (session === null) throw new Error('bootEngine before start')

    const handle = await this.options.engine.start({
      callId: this.options.callId,
      businessId: this.options.businessId,
      systemPrompt: session.systemPrompt,
      // The tool list a business has switched something off in is already narrowed by
      // `openCallSession`. It is registered with the engine once, at session start, and
      // never changed — it is half of the cacheable prefix.
      tools: session.tools,
      voiceId: this.options.voice.voiceId,
      language: this.options.voice.language,
      speakingRate: this.options.voice.speakingRate,
      engineSampleRate: this.options.engineSampleRate,
      replay,
    })

    handle.onAudioOut((frame) => this.pipeline.pushOutbound(frame))
    handle.onTurnEnd(() => {
      this.pipeline.flushOutbound()
      void this.touch()
    })
    handle.onTranscript((delta) => this.handleTranscript(delta))
    handle.onToolCall(async (call) => this.runTool(call))
    handle.onUsage((usage) => {
      this.tokensIn += usage.inputTokens
      this.tokensOut += usage.outputTokens
    })
    handle.onSpeechStarted(() => this.handleSpeechStarted())
    handle.onSpeechStopped(() => {
      this.latency.startTurn()
      this.awaitingLatencyTurnId = null
      void this.moveTo('active')
    })
    handle.onError((error) => {
      this.logger.warn('engine error', { code: error.code, message: error.message })
      if (error.code === 'connection_lost' || error.code === 'connection_failed') {
        void this.handleLadder(() => this.ladder.engineDropped(error.code))
        return
      }
      if (error.fatal) void this.handleLadder(() => this.ladder.escalate(error.code))
    })

    this.engineHandle = handle
  }

  /* -------------------------------------------------------------- inbound */

  /** One frame off the WebSocket. The provider decides what it is. */
  async handleInbound(raw: string): Promise<void> {
    if (this.finished) return
    const event = this.options.provider.decodeInbound(raw, this.mediaRef, this.pipeline.elapsedMs)
    await this.handleEvent(event)
  }

  private async handleEvent(event: InboundEvent): Promise<void> {
    switch (event.kind) {
      case 'connected':
        return

      case 'start': {
        this.mediaRef.streamSid = event.streamSid
        // VOICE.md §2.3: the provider's From/To must match the call record the JWT named.
        // A mismatch means the socket is not the call it claims to be.
        if (
          (event.context.from.length > 0 && event.context.from !== this.options.from) ||
          (event.context.to.length > 0 && event.context.to !== this.options.to)
        ) {
          this.logger.error('start event does not match the call record', {
            expected: { from: this.options.from, to: this.options.to },
            got: { from: event.context.from, to: event.context.to },
          })
          this.options.closeSocket(4403, 'call mismatch')
          await this.finish('ended', 'start_mismatch')
        }
        return
      }

      case 'audio': {
        for (const frame of this.pipeline.pushInbound(event.frame)) {
          this.engineHandle?.pushAudio(frame)
        }
        return
      }

      case 'dtmf':
        await this.handleDtmf(event.digit)
        return

      case 'mark':
        this.pipeline.acknowledgeMark(event.name)
        return

      case 'stop':
        await this.finish('ended', event.reason ?? 'caller_hung_up')
        return

      case 'ignored':
        return

      default: {
        const exhaustive: never = event
        this.logger.warn('unhandled inbound event', { event: String(exhaustive) })
      }
    }
  }

  /**
   * "Press 1 for a human." Cheap, reliable, and it works when speech recognition does not.
   *
   * DTMF bypasses the engine entirely — it is a control channel, and it must keep working
   * at every level of the failure ladder, including the levels where the engine is the
   * thing that broke (VOICE.md §4.4).
   */
  private async handleDtmf(digit: string): Promise<void> {
    const action = DTMF_ACTIONS[digit]
    if (action === undefined) return
    this.logger.info('dtmf control', { digit, action })
    if (action === 'transfer') {
      await this.escalation.transfer(this.options.businessId, {
        callId: this.options.callId,
        reason: 'dtmf_1',
        contextSummary: 'The caller pressed 1 to reach a person.',
      })
      return
    }
    await this.escalation.voicemail(this.options.businessId, {
      callId: this.options.callId,
      reason: 'dtmf_0',
    })
  }

  /* -------------------------------------------------------------- barge-in */

  /**
   * The caller started speaking. If the agent was talking, this is a barge-in and all
   * three steps of VOICE.md §5 run — the third one inside the engine.
   */
  private handleSpeechStarted(): void {
    if (!this.pipeline.state.isSpeaking) return
    // Emitted before the three steps run, so it marks *detection* — the moment VOICE.md
    // §5 starts counting the 200 ms from. The 80 ms jitter buffer and the 120 ms of
    // continuous speech §5.3 requires are both upstream of it and deliberate.
    this.options.onObservable?.({ kind: 'barge_in', playedMs: this.pipeline.playedMs() })
    const playedMs = this.pipeline.bargeIn()
    this.engineHandle?.interrupt(playedMs)
    this.pipeline.resumeAfterInterrupt()
    this.logger.debug('barge-in', { played_ms: Math.round(playedMs) })
    this.emitState()
  }

  /** Text typed on `/dev/call`, or recognised by the browser. Same path as speech. */
  pushCallerText(text: string): void {
    if (this.finished) return
    this.handleSpeechStarted()
    this.engineHandle?.pushText(text)
  }

  /* ------------------------------------------------------------ transcript */

  private handleTranscript(delta: {
    turnId: string
    role: 'assistant' | 'caller'
    text: string
    isFinal: boolean
    startedMs: number
    endedMs?: number
  }): void {
    if (!delta.isFinal) return
    const latencyMs = delta.role === 'assistant' ? this.latency.takePending() : null
    // Text before audio is the normal order (the engine knows the sentence before it has
    // finished saying it), so the measurement usually lands after this row. Remember the
    // turn so `handleFirstByte` can stamp it rather than leaving it for the next one.
    if (delta.role === 'assistant' && latencyMs === null && this.awaitingLatencyTurnId === null) {
      this.awaitingLatencyTurnId = delta.turnId
    }
    this.transcript.record({
      turnId: delta.turnId,
      role: delta.role,
      text: delta.text,
      startedMs: delta.startedMs,
      endedMs: delta.endedMs ?? null,
      turnLatencyMs: latencyMs,
      toolName: null,
    })
    this.options.onObservable?.({
      kind: 'transcript',
      role: delta.role,
      text: delta.text,
      turnId: delta.turnId,
      latencyMs,
    })
    void this.touch()
  }

  private handleFirstByte(): void {
    const measured = this.latency.firstByte()
    if (measured === null) return

    // The turn this measures already has a row. Stamp it there and re-emit, so the call
    // detail screen shows the number against the sentence it belongs to.
    const turnId = this.awaitingLatencyTurnId
    if (turnId !== null) {
      this.awaitingLatencyTurnId = null
      const stamped = this.transcript.stampLatency(turnId, measured.latencyMs)
      if (stamped !== null) {
        this.latency.takePending()
        this.options.onObservable?.({
          kind: 'transcript',
          role: stamped.role,
          text: stamped.text,
          turnId,
          latencyMs: stamped.turnLatencyMs,
        })
      }
    }

    this.logger.debug('turn latency', {
      latency_ms: Math.round(measured.latencyMs),
      tool_calls: measured.toolCalls,
      filler: measured.hadFiller,
    })
    const summary = this.latency.summary()
    this.options.onObservable?.({ kind: 'latency', p50: summary.p50, p95: summary.p95 })
  }

  /* ----------------------------------------------------------------- tools */

  /**
   * One tool call: through `ToolExecutor`, which owns tenant injection, validation, the
   * confirmation gate, idempotency, the timeout, and the log row.
   *
   * The session's only additions are the ladder bookkeeping and the state flip to
   * `tool_pending`, both of which need to know about the *call* rather than the tool.
   */
  private async runTool(call: EngineToolCall): Promise<ToolResult<unknown>> {
    const executor = this.executor
    if (executor === null) {
      return { ok: false, code: 'INTERNAL', message: 'the call is not ready', retryable: false }
    }

    this.latency.noteToolCall()
    await this.moveTo('tool_pending')
    const startedAt = this.now()
    const result = await executor.execute(call.name, call.arguments, this.latency.samples.length + 1)
    const durationMs = this.now() - startedAt

    this.options.onObservable?.({
      kind: 'tool',
      name: call.name,
      ok: result.ok,
      durationMs,
      code: result.ok ? null : result.code,
    })
    this.logger.info('tool', {
      name: call.name,
      ok: result.ok,
      duration_ms: durationMs,
      code: result.ok ? null : result.code,
    })

    if (result.ok) this.ladder.noteToolSuccess()
    else await this.handleLadder(() => this.ladder.noteToolError(call.name))

    // Rule 2: a rate limit is not a warning. The caller goes to a person.
    if (executor.mustTransfer && !this.finished) {
      await this.handleLadder(() => this.ladder.escalate('tool_budget_exhausted'))
    }

    await this.moveTo('active')
    return result
  }

  /* -------------------------------------------------------- failure ladder */

  private ladderActions(): LadderActions {
    return {
      say: async (text) => {
        await this.engineHandle?.say(text)
      },

      /**
       * Hold audio with no engine involved — level 3 plays it *before* the reconnect,
       * because the reconnect takes up to two seconds and two seconds of silence is when
       * people hang up.
       */
      playHoldAudio: async () => {
        this.pipeline.playRaw(
          synthesizeSpeech(HOLD_LINE, { sampleRate: this.options.engineSampleRate }),
          this.options.engineSampleRate,
        )
        return Promise.resolve()
      },

      reconnectEngine: async () => {
        const previous = this.engineHandle
        const replay = (previous?.history() ?? []).slice(-REPLAY_TURNS)
        try {
          await previous?.close()
        } catch {
          // A socket that is already gone does not need closing politely.
        }
        this.engineHandle = null
        try {
          await this.bootEngine(replay)
          this.logger.info('engine reconnected', { replayed_turns: replay.length })
          return true
        } catch (error: unknown) {
          this.logger.error('engine reconnect failed', { error: String(error) })
          return false
        }
      },

      captureLead: async (reason) => {
        const executor = this.executor
        if (executor === null) return false
        const result = await executor.execute(
          'create_lead',
          {
            name: 'Caller',
            phone: this.options.from,
            interest: 'Callback requested after a system error',
            notes: reason,
          },
          this.latency.samples.length + 1,
        )
        return result.ok
      },

      transfer: async (reason) => {
        const outcome = await this.escalation.transfer(this.options.businessId, {
          callId: this.options.callId,
          reason,
          contextSummary: 'The assistant could not complete the call.',
        })
        return outcome.transferring
      },

      voicemail: async (reason) => {
        await this.escalation.voicemail(this.options.businessId, {
          callId: this.options.callId,
          reason,
        })
        return true
      },

      /**
       * Level 6. A static file, not TTS: if TTS is what broke, generating the apology
       * with TTS will also fail (MASTER-PLAN 5.7).
       */
      playFallbackAndHangUp: async (reason) => {
        try {
          const fallback = await loadFallbackAudio()
          this.pipeline.playRaw(fallback.pcm, fallback.sampleRate)
        } catch (error: unknown) {
          this.logger.error('fallback audio unavailable', { error: String(error) })
        }
        await this.finish('ended', `total_failure:${reason}`)
      },

      alert: (reason, detail) => {
        // Phase 6 routes this to Sentry and to the owner. Until then it is a log line
        // that is unmistakably not an ordinary error.
        this.logger.fatal('call_failure', { reason, ...detail })
      },
    }
  }

  private async handleLadder(run: () => Promise<{ level: number; action: string }>): Promise<void> {
    const outcome = await run()
    this.logger.info('failure ladder', { level: outcome.level, action: outcome.action })
    this.options.onObservable?.({ kind: 'ladder', level: outcome.level, action: outcome.action })
    if (outcome.level >= 3) await this.moveTo('failing')
  }

  /* ----------------------------------------------------------- hard caps */

  /**
   * The 15-minute cap. A timer, not a check on each frame: a call that has gone quiet
   * still costs money, and a per-frame check never fires on the call that stopped
   * sending frames.
   */
  private armDurationCap(): void {
    const remaining = this.options.maxCallSeconds * 1000 - (this.now() - this.startedAt)
    this.durationTimer = setTimeout(
      () => {
        this.logger.warn('call duration cap reached', { seconds: this.options.maxCallSeconds })
        void this.finish('ended', 'max_duration')
      },
      Math.max(1_000, Math.min(remaining, MAX_CALL_DURATION_MS)),
    )
    this.durationTimer.unref?.()
  }

  /* ------------------------------------------------------------- lifecycle */

  private async moveTo(next: CallState): Promise<void> {
    if (this.finished) return
    const planned = this.callState.plan(next)
    if (planned === null) return
    const result = await transitionCall(
      { calls: this.options.deps.calls, clock: this.options.deps.clock },
      this.options.businessId,
      this.options.callId,
      planned,
    )
    if (!result.ok) {
      this.logger.warn('call transition rejected', { to: planned, code: result.code })
      return
    }
    this.callState.commit(planned)
    this.emitState()
  }

  private emitState(): void {
    this.options.onObservable?.({
      kind: 'state',
      call: this.callState.state,
      media: this.pipeline.state.state,
    })
  }

  private async touch(): Promise<void> {
    // The watchdog's only input. Cheap on purpose — one column, no read first.
    await touchCall(
      { calls: this.options.deps.calls, clock: this.options.deps.clock },
      this.options.businessId,
      this.options.callId,
    ).catch((error: unknown) =>
      this.logger.warn('touch failed', { error: String(error) }),
    )
  }

  /**
   * The socket closed, from either end.
   *
   * Idempotent: a caller hanging up mid-transfer fires both `stop` and a socket close, and
   * finalising twice would overwrite `end_reason` with the less informative one.
   */
  async finish(
    state: Extract<CallState, 'ended' | 'transferred' | 'voicemail'>,
    reason: string,
  ): Promise<void> {
    if (this.finished) return
    this.finished = true
    this.endReason = reason

    if (this.durationTimer !== null) clearTimeout(this.durationTimer)
    this.pipeline.close()

    try {
      await this.engineHandle?.close()
    } catch (error: unknown) {
      this.logger.warn('engine close failed', { error: String(error) })
    }

    // Transcripts before the call row: the row's `ended_at` is what the summary job waits
    // for, and a job that starts before the last three seconds of transcript is written
    // summarises a truncated call.
    await this.transcript.stop()

    const summary = this.latency.summary()
    const closed = await endCallRow(
      {
        calls: this.options.deps.calls,
        holds: this.options.deps.holds,
        audit: this.options.deps.audit,
        clock: this.options.deps.clock,
      },
      this.options.businessId,
      {
        callId: this.options.callId,
        reason,
        state,
        resolvedByAi: state === 'ended' && this.ladder.highestLevel < 4,
        tokensIn: this.tokensIn,
        tokensOut: this.tokensOut,
      },
    )
    if (!closed.ok) {
      this.logger.error('failed to close the call row', { code: closed.code })
    }

    this.callState.commit(state)
    this.logger.info('call finished', {
      reason,
      state,
      turns: summary.count,
      p50_latency_ms: summary.p50,
      p95_latency_ms: summary.p95,
      ladder_level: this.ladder.highestLevel,
      transferred_to: this.transferredTo === null ? null : 'redacted',
    })
    this.emitState()
    this.options.closeSocket(1000, reason)
  }

  /** For the dev page and for tests. */
  get diagnostics(): {
    readonly endReason: string | null
    readonly ladderLevel: number
    readonly toolCalls: readonly string[]
    readonly latency: ReturnType<LatencyTracker['summary']>
    readonly escalations: readonly { kind: string; reason: string }[]
  } {
    return {
      endReason: this.endReason,
      ladderLevel: this.ladder.highestLevel,
      toolCalls: this.executor?.callNames ?? [],
      latency: this.latency.summary(),
      escalations: this.escalation.events,
    }
  }

  /** Exposed so a test can drive the engine's audio path without a socket. */
  get media(): MediaPipeline {
    return this.pipeline
  }
}

export type { AudioFrame }
