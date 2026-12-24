/**
 * The audio primitives from VOICE.md §1.1.
 *
 * `Int16Array`, not `Buffer`: resampling is arithmetic on samples, and `Buffer` invites
 * byte-level off-by-one errors at frame boundaries. Conversion to and from bytes happens
 * exactly twice on a call — in `decodeInboundFrame` and `encodeOutboundFrame` — and
 * lives in `pcm.ts`, not here.
 */

export type SampleRate = 8000 | 16000 | 24000 | 48000

/** Raw linear PCM, 16-bit signed, little-endian, mono. The only audio format that
 *  crosses an internal boundary. Encoded formats live inside providers. */
export interface AudioFrame {
  readonly pcm: Int16Array
  readonly sampleRate: SampleRate
  /** ms since the media socket opened. Monotonic. Drives latency instrumentation. */
  readonly timestampMs: number
}

export const BYTES_PER_SAMPLE = 2

export function samplesForMs(sampleRate: SampleRate, ms: number): number {
  return Math.round((sampleRate * ms) / 1000)
}

export function msForSamples(sampleRate: SampleRate, samples: number): number {
  return (samples * 1000) / sampleRate
}

export function frameDurationMs(frame: AudioFrame): number {
  return msForSamples(frame.sampleRate, frame.pcm.length)
}

/** Bytes of PCM16 that carry one millisecond. 16 at 8 kHz — the number in VOICE.md §5.2. */
export function bytesPerMs(sampleRate: SampleRate): number {
  return (sampleRate * BYTES_PER_SAMPLE) / 1000
}

export function silentFrame(
  sampleRate: SampleRate,
  durationMs: number,
  timestampMs: number,
): AudioFrame {
  return { pcm: new Int16Array(samplesForMs(sampleRate, durationMs)), sampleRate, timestampMs }
}

/**
 * Peak absolute amplitude, 0-1. Used by the mock engine's energy gate and by the
 * `/dev/call` meter; never by anything that decides a turn boundary on its own, because
 * energy is not speech (VOICE.md §5.3).
 */
export function peakLevel(pcm: Int16Array): number {
  let peak = 0
  for (let i = 0; i < pcm.length; i += 1) {
    const sample = Math.abs(pcm[i]!)
    if (sample > peak) peak = sample
  }
  return peak / 32768
}

/** RMS amplitude, 0-1. */
export function rmsLevel(pcm: Int16Array): number {
  if (pcm.length === 0) return 0
  let sum = 0
  for (let i = 0; i < pcm.length; i += 1) {
    const sample = pcm[i]! / 32768
    sum += sample * sample
  }
  return Math.sqrt(sum / pcm.length)
}
