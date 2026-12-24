/**
 * telephony provider — interface, implementations, and a mock that actually works.
 *
 * PROVIDER_MODE=mock must give a fully functional product with zero API keys
 * (CLAUDE.md #5). The mock is not a stub; it is a first-class implementation that speaks
 * the same wire envelope as Exotel so `CallSession` cannot tell them apart.
 */

export const CONCERN = 'telephony' as const

export type {
  AnswerInstruction,
  AudioSpec,
  E164,
  InboundEvent,
  IncomingCallContext,
  MediaSessionRef,
  RawRequest,
  TelephonyProvider,
  TelephonyProviderName,
} from './types'
export { outboundChunkBytes, silenceByteFor, wireBytesPerMs } from './types'

export {
  CALL_TOKEN_AUDIENCE,
  DEFAULT_TOKEN_TTL_SECONDS,
  issueCallToken,
  verifyCallToken,
} from './call-token'
export type {
  CallTokenClaims,
  CallTokenFailure,
  CallTokenResult,
  IssueCallTokenInput,
} from './call-token'

export { MOCK_AUDIO_SPEC, MockTelephonyProvider } from './mock'
export { EXOTEL_AUDIO_SPEC, ExotelProvider, normaliseExotelNumber } from './exotel'
export type { ExotelOptions } from './exotel'
export { TWILIO_AUDIO_SPEC, TwilioProvider, twilioSignature } from './twilio'
export type { TwilioOptions } from './twilio'

import { MockTelephonyProvider } from './mock'
import { ExotelProvider, type ExotelOptions } from './exotel'
import { TwilioProvider, type TwilioOptions } from './twilio'
import type { TelephonyProvider, TelephonyProviderName } from './types'

export interface TelephonyFactoryOptions {
  readonly exotel?: ExotelOptions
  readonly twilio?: TwilioOptions
}

/**
 * Composition happens in `apps/*`, never in core — this is the one place a name becomes
 * an implementation, and it is called from a server entrypoint with env already
 * validated.
 *
 * Plivo is in the enum and not here on purpose: `packages/config` accepts it because the
 * migration path matters, and shipping a half-written Plivo transport that silently
 * mangles mu-law would be worse than a clear error at boot.
 */
export function createTelephonyProvider(
  name: TelephonyProviderName,
  options: TelephonyFactoryOptions = {},
): TelephonyProvider {
  switch (name) {
    case 'mock':
      return new MockTelephonyProvider()
    case 'exotel':
      return new ExotelProvider(options.exotel ?? {})
    case 'twilio':
      return new TwilioProvider(options.twilio ?? {})
    case 'plivo':
      throw new Error('TELEPHONY_PROVIDER=plivo is not implemented yet (Phase 5)')
    default: {
      const exhaustive: never = name
      throw new Error(`unknown telephony provider ${String(exhaustive)}`)
    }
  }
}
