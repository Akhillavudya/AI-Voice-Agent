/**
 * speech provider — interface, implementations, and a mock that actually works.
 *
 * PROVIDER_MODE=mock must give a fully functional product with zero API keys
 * (CLAUDE.md #5). `MockSpeechEngine` is not a stub: it drives the same tool executor and
 * books the same appointment as the hosted engine, and it is what 95 % of agent
 * development happens against.
 */

export const CONCERN = 'speech' as const

export type {
  AgentSession,
  EngineError,
  EngineErrorCode,
  EngineHandle,
  EngineToolCall,
  EngineToolResult,
  EngineTurn,
  EngineUsage,
  SpeechEngine,
  SpeechEngineName,
  TranscriptDelta,
} from './types'

export { DEFAULT_VAD, EnergyVad } from './vad'
export type { VadEvent, VadOptions } from './vad'

export { MockSpeechEngine } from './mock/engine'
export type { MockSpeechEngineOptions } from './mock/engine'

export { RealtimeS2SEngine } from './realtime/engine'
export type { RealtimeEngineOptions } from './realtime/engine'
export {
  DEFAULT_TURN_DETECTION,
  REALTIME_SAMPLE_RATE,
  REALTIME_URL,
  parseServerEvent,
  sessionUpdate,
  truncateItem,
} from './realtime/protocol'
export type { ServerEvent, TurnDetectionConfig } from './realtime/protocol'
export { ContextTrimmer, DEFAULT_KEEP_TURNS } from './realtime/context'
export type { TrimmerOptions } from './realtime/context'
export { nodeSocketFactory } from './realtime/socket'
export type { RealtimeSocket, RealtimeSocketFactory, RealtimeSocketHandlers } from './realtime/socket'

import { MockSpeechEngine, type MockSpeechEngineOptions } from './mock/engine'
import { RealtimeS2SEngine, type RealtimeEngineOptions } from './realtime/engine'
import type { SpeechEngine, SpeechEngineName } from './types'

export interface SpeechFactoryOptions {
  readonly mock?: MockSpeechEngineOptions
  readonly realtime?: Omit<RealtimeEngineOptions, 'apiKey'> & { readonly apiKey?: string }
}

export function createSpeechEngine(
  name: SpeechEngineName,
  options: SpeechFactoryOptions = {},
): SpeechEngine {
  switch (name) {
    case 'mock':
      return new MockSpeechEngine(options.mock ?? {})
    case 'realtime': {
      const apiKey = options.realtime?.apiKey
      if (apiKey === undefined) throw new Error('SPEECH_ENGINE=realtime needs OPENAI_API_KEY')
      return new RealtimeS2SEngine({ ...options.realtime, apiKey })
    }
    case 'cascaded':
      // ADR-004: Pipecat, Phase 5. Deliberately absent rather than half-written — a
      // cascaded pipeline that mishandles turn detection is worse than none.
      throw new Error('SPEECH_ENGINE=cascaded is not implemented yet (Phase 5)')
    default: {
      const exhaustive: never = name
      throw new Error(`unknown speech engine ${String(exhaustive)}`)
    }
  }
}
