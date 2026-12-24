/**
 * audio — the media primitives shared by every telephony provider and every speech
 * engine: PCM conversion, mu-law, polyphase resampling, the jitter buffer, the outbound
 * framer, and the pacer.
 *
 * It is a concern folder like the others because it has exactly the same property: the
 * pieces here are provider-agnostic, they are the part of the media path that is easy to
 * get subtly wrong, and they are all unit-testable with no socket and no key.
 */

export const CONCERN = 'audio' as const

export type { AudioFrame, SampleRate } from './types'
export {
  BYTES_PER_SAMPLE,
  bytesPerMs,
  frameDurationMs,
  msForSamples,
  peakLevel,
  rmsLevel,
  samplesForMs,
  silentFrame,
} from './types'

export {
  bytesFromPcm16,
  clampSample,
  concatBytes,
  decodeBase64,
  encodeBase64,
  pcm16FromBytes,
} from './pcm'

export {
  MULAW_SILENCE,
  mulawDecode,
  mulawDecodeSample,
  mulawEncode,
  mulawEncodeSample,
} from './mulaw'

export {
  DEFAULT_CUTOFF_FRACTION,
  DEFAULT_FILTER_MS,
  DEFAULT_KAISER_BETA,
  Resampler,
  createResampler,
  designLowPass,
} from './resample'
export type { ResamplerOptions } from './resample'

export { DEFAULT_JITTER_MS, JitterBuffer } from './jitter'
export type { JitterBufferOptions, JitterStats } from './jitter'

export { OutboundFramer } from './framer'
export type { FramerOptions } from './framer'

export { DEFAULT_LEAD_MS, OutboundPacer } from './pacer'
export type { PacerOptions, TimerHandle } from './pacer'

export { WORDS_PER_SECOND, fallbackTone, spokenDurationMs, synthesizeSpeech } from './synth'
export type { SynthOptions } from './synth'
