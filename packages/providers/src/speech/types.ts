/**
 * The `SpeechEngine` interface from VOICE.md §1.3 — one interface, two very different
 * implementations (MASTER-PLAN 6.3).
 *
 * The engine owns turn-taking. That is the whole reason the interface is shaped like
 * this rather than as `transcribe()` / `synthesize()`: with a speech-to-speech model the
 * VAD, the endpointer, the barge-in detector and the tool caller are all inside one
 * WebSocket, and pretending otherwise would mean re-implementing turn detection in
 * `apps/voice` in order to throw it away.
 *
 * What `apps/voice` keeps is everything the engine cannot know: the media socket, the
 * resampler, the framer, the pacer, the database, and the failure ladder.
 */

import type { AudioFrame, SampleRate } from '../audio/types'
import type { JsonSchema, LLMToolDefinition } from '../llm/types'

export type SpeechEngineName = 'mock' | 'realtime' | 'cascaded'

/** One turn of history, for the reconnect replay in VOICE.md §7.1. */
export interface EngineTurn {
  readonly role: 'assistant' | 'caller'
  readonly text: string
}

export interface AgentSession {
  readonly callId: string
  readonly businessId: string
  /**
   * The static prefix. Set once at session start and never changed mid-call — that
   * stability is what makes prompt caching work, and prompt caching is the difference
   * between $0.05/min and $0.46/min on a long call (MASTER-PLAN 6.3).
   */
  readonly systemPrompt: string
  readonly tools: readonly LLMToolDefinition[]
  readonly voiceId: string
  readonly language: string
  readonly speakingRate: number
  /** Native rate the engine wants. The resampler targets this. */
  readonly engineSampleRate: SampleRate
  /** Replayed as context after a reconnect. Last three turns, no more (VOICE.md §7.1). */
  readonly replay?: readonly EngineTurn[]
  /** A running summary of everything trimmed out of the context so far. */
  readonly summary?: string | null
}

export interface TranscriptDelta {
  /**
   * Stable id for the turn this text belongs to.
   *
   * The transcript buffer upserts on it rather than appending, which is what lets
   * barge-in *correct* an assistant turn: the engine emits the full sentence when it
   * finishes generating and a shorter final for the same `turnId` once it knows how much
   * was actually played. Without the id there would be two rows and the call detail
   * screen would show a sentence the caller never heard.
   */
  readonly turnId: string
  readonly role: 'assistant' | 'caller'
  readonly text: string
  readonly isFinal: boolean
  readonly startedMs: number
  readonly endedMs?: number
}

export interface EngineToolCall {
  readonly id: string
  readonly name: string
  /** Raw, exactly as the model emitted it. Validation is the executor's job. */
  readonly arguments: unknown
}

/** What the executor hands back. Serialised straight into the model's context. */
export type EngineToolResult = unknown

export type EngineErrorCode =
  | 'connection_lost'
  | 'connection_failed'
  | 'auth'
  | 'rate_limited'
  | 'protocol'
  | 'timeout'
  | 'internal'

export interface EngineError {
  readonly code: EngineErrorCode
  readonly message: string
  /** True when reconnecting cannot help — a bad key, a rejected model. */
  readonly fatal: boolean
}

export interface EngineUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  /** The part that came from the cache. What makes the unit economics work or not. */
  readonly cachedInputTokens: number
  readonly audioInputTokens: number
  readonly audioOutputTokens: number
}

export interface EngineHandle {
  /**
   * The agent speaks first.
   *
   * A real turn, not a `say()`: the greeting carries the AI disclosure (COMPLIANCE §2),
   * it belongs in the transcript, and the model has to remember having said it. Explicit
   * rather than implied by `start()` because the session has state to arrange first — the
   * call row moves to `greeting`, and the media pipeline has to be ready for audio.
   */
  greet(): void

  /** Caller audio, already resampled to `engineSampleRate`. */
  pushAudio(frame: AudioFrame): void

  /**
   * Caller *text*, for a transport that carries words rather than samples.
   *
   * Not a mock affordance: `/dev/call` uses it for typed input and for the browser's own
   * speech recognition, and the realtime engine accepts it too, which is what lets the
   * same page drive either engine.
   */
  pushText(text: string): void

  onAudioOut(cb: (frame: AudioFrame) => void): void
  onTranscript(cb: (delta: TranscriptDelta) => void): void
  onToolCall(cb: (call: EngineToolCall) => Promise<EngineToolResult>): void
  onUsage(cb: (usage: EngineUsage) => void): void

  /** The caller started speaking. Barge-in candidate. */
  onSpeechStarted(cb: () => void): void
  /** The caller stopped speaking. **Starts the turn-latency clock.** */
  onSpeechStopped(cb: () => void): void
  onTurnEnd(cb: () => void): void
  onError(cb: (error: EngineError) => void): void

  /**
   * Barge-in. Stop speaking now AND truncate the engine's own context to what was
   * actually played out.
   *
   * `playedMs` is milliseconds, not a flag, because the engine needs a number to
   * truncate correctly. Skip this and the model's context says "…Priya is free at four"
   * while the caller heard "…so that'll be twelve hun—", and ten turns later the agent
   * says "as I mentioned, four o'clock" to a baffled human. VOICE.md §5.1.
   */
  interrupt(playedMs: number): void

  /**
   * Out-of-band speech: fillers, failure-ladder scripts.
   *
   * Does **not** become a conversation turn and does not enter the model's context as an
   * assistant message. If fillers enter the context the model starts imitating them and
   * every reply opens with "one moment" (VOICE.md §6.2).
   */
  say(text: string): Promise<void>

  /** Everything said so far, newest last. Feeds the reconnect replay. */
  history(): readonly EngineTurn[]

  close(): Promise<void>
}

export interface SpeechEngine {
  readonly name: SpeechEngineName
  start(session: AgentSession): Promise<EngineHandle>
}

export type { JsonSchema, LLMToolDefinition }
