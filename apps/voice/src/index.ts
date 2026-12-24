/**
 * apps/voice — the media server. Fastify + ws, one long-lived Node process.
 *
 * NEVER deploy this to serverless. A call is a bidirectional WebSocket held open
 * for 2-10 minutes at ~50 frames/sec each way. See docs/ARCHITECTURE.md section 2.
 *
 * The entrypoint starts with `assertEnv()` so a misconfigured process dies before it can
 * answer a phone.
 */

export const SERVICE_NAME = 'nova-voice' as const

export { loadVoiceConfig, resetVoiceConfig } from './config'
export type { VoiceConfig } from './config'
export { buildRuntime } from './deps'
export type { VoiceRuntime } from './deps'
export { buildServer } from './server'
export { CallSession } from './session/call-session'
export type { CallSessionOptions, ObservableEvent } from './session/call-session'
export { CallStateTracker, MediaStateMachine } from './session/state-machine'
export type { MediaState } from './session/state-machine'
export { FailureLadder, RECONNECT_BUDGET_MS, REPLAY_TURNS } from './session/failure-ladder'
export type { LadderActions, LadderLevel, LadderOutcome } from './session/failure-ladder'
export { FLUSH_INTERVAL_MS, TranscriptBuffer } from './session/transcript-buffer'
export type { BufferedSegment } from './session/transcript-buffer'
export { LatencyTracker } from './session/latency'
export type { TurnLatency } from './session/latency'
export { MediaEscalation } from './session/escalation'
export {
  CONTEXT_TTL_SECONDS,
  MemoryCacheStore,
  ResilientCache,
  contextCacheKey,
  openCacheStore,
  withContextCache,
} from './session/context-cache'
export type { CacheStore, ContextReaders } from './session/context-cache'
export { MediaPipeline } from './media/pipeline'
export { createLogger, silentLogger } from './log'
export type { Logger, LogLevel } from './log'
export { loadFallbackAudio } from './assets'
