/**
 * Polyphase FIR resampling, VOICE.md §3.
 *
 * The rule the rest of the file exists to keep: **never drop or duplicate samples**.
 * Naive decimation aliases everything above 4 kHz back into the speech band as a
 * metallic buzz and measurably degrades ASR accuracy — the model gets worse at exactly
 * the noisy telephone audio it most needs to handle. Naive upsampling produces a
 * zero-order hold whose images at multiples of 8 kHz no TTS-trained encoder has ever
 * seen.
 *
 * The design is the standard rational L/M resampler:
 *
 *     x ──► ↑L (zero-stuff) ──► LPF at min(fin,fout)/2 ──► ↓M ──► y
 *
 * implemented as L sub-filters so the zeros are never multiplied. For the case that
 * matters (8 kHz telephony ↔ 24 kHz OpenAI Realtime) L/M is 3/1 or 1/3, which is the
 * good case: an integer ratio needs no fractional-delay interpolation.
 *
 * The filter state — the tap delay line — is per direction, per call, and persists
 * across frames. Resetting it every frame produces a click at every frame boundary,
 * which is the single most common resampling bug and the reason `Resampler` is a class
 * rather than a function.
 *
 * Non-null assertions in the inner loops are deliberate: every index is bounded by the
 * loop that produced it, and `?? 0` in a 768,000-MAC-per-second path buys nothing.
 */

import { clampSample } from './pcm'
import type { SampleRate } from './types'

/** VOICE.md §3.3: "windowed-sinc, Kaiser window, β ≈ 8, 96 taps at 24 kHz". */
export const DEFAULT_KAISER_BETA = 8
export const DEFAULT_FILTER_MS = 4
/** Cutoff as a fraction of the lower Nyquist. 0.9 → 3.6 kHz for an 8 kHz signal. */
export const DEFAULT_CUTOFF_FRACTION = 0.9

export interface ResamplerOptions {
  readonly from: SampleRate
  readonly to: SampleRate
  /** Total taps at the internal rate. Defaults to ~4 ms, i.e. 96 at 24 kHz. */
  readonly taps?: number
  readonly beta?: number
  readonly cutoffFraction?: number
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** Modified Bessel function of the first kind, order 0. Series form; converges fast. */
function besselI0(x: number): number {
  let sum = 1
  let term = 1
  const half = x / 2
  for (let k = 1; k < 50; k += 1) {
    term *= (half / k) * (half / k)
    sum += term
    if (term < sum * 1e-16) break
  }
  return sum
}

/**
 * Windowed-sinc low-pass, Kaiser window.
 *
 * `cutoffNorm` is the cutoff as a fraction of the internal sample rate (so 0.15 is
 * 3.6 kHz at 24 kHz). `gain` is L for an interpolating filter: zero-stuffing divides the
 * signal's energy by L and the filter has to put it back, otherwise upsampling quietly
 * attenuates by 9.5 dB and the caller thinks the agent is mumbling.
 */
export function designLowPass(
  taps: number,
  cutoffNorm: number,
  beta: number,
  gain: number,
): Float64Array {
  const h = new Float64Array(taps)
  const center = (taps - 1) / 2
  const denominator = besselI0(beta)

  for (let n = 0; n < taps; n += 1) {
    const offset = n - center
    const sinc =
      offset === 0 ? 2 * cutoffNorm : Math.sin(2 * Math.PI * cutoffNorm * offset) / (Math.PI * offset)
    const ratio = (2 * n) / (taps - 1) - 1
    const window = besselI0(beta * Math.sqrt(Math.max(0, 1 - ratio * ratio))) / denominator
    h[n] = sinc * window * gain
  }
  return h
}

/**
 * A stateful rational resampler. One instance per direction, per call.
 *
 * Not thread-safe and not reentrant, which on a single Node event loop is the same thing
 * as "do not share it between two calls".
 */
export class Resampler {
  readonly from: SampleRate
  readonly to: SampleRate
  /** Interpolation factor. */
  readonly l: number
  /** Decimation factor. */
  readonly m: number
  private readonly subLen: number
  private readonly coefficients: Float64Array
  /** The tap delay line: the last `subLen - 1` input samples, oldest first. */
  private history: Float64Array
  /** Position, in internal-rate samples, of the next output. */
  private phasePosition = 0
  /** Absolute index of the next input sample the stream will deliver. */
  private streamPosition = 0

  constructor(options: ResamplerOptions) {
    this.from = options.from
    this.to = options.to

    const divisor = gcd(options.to, options.from)
    this.l = options.to / divisor
    this.m = options.from / divisor

    const internalRate = options.from * this.l
    const desiredTaps = options.taps ?? Math.round((internalRate * DEFAULT_FILTER_MS) / 1000)
    this.subLen = Math.max(8, Math.ceil(desiredTaps / this.l))
    const totalTaps = this.subLen * this.l

    const lowerRate = Math.min(options.from, options.to)
    const cutoffNorm =
      ((options.cutoffFraction ?? DEFAULT_CUTOFF_FRACTION) * (lowerRate / 2)) / internalRate

    this.coefficients = designLowPass(
      totalTaps,
      cutoffNorm,
      options.beta ?? DEFAULT_KAISER_BETA,
      this.l,
    )
    this.history = new Float64Array(this.subLen - 1)
  }

  /** Total taps at the internal rate. Exposed for tests and for the latency budget. */
  get taps(): number {
    return this.coefficients.length
  }

  /** Group delay in milliseconds, referred to the output rate. */
  get groupDelayMs(): number {
    return ((this.taps - 1) / 2 / (this.from * this.l)) * 1000
  }

  get isIdentity(): boolean {
    return this.l === 1 && this.m === 1
  }

  reset(): void {
    this.history = new Float64Array(this.subLen - 1)
    this.phasePosition = 0
    this.streamPosition = 0
  }

  process(input: Int16Array): Int16Array {
    if (this.isIdentity) return input.slice()
    if (input.length === 0) return new Int16Array(0)

    const historyLen = this.history.length
    const window = new Float64Array(historyLen + input.length)
    window.set(this.history, 0)
    for (let i = 0; i < input.length; i += 1) window[historyLen + i] = input[i]!

    // Absolute stream index of window[0].
    const windowBase = this.streamPosition - historyLen
    const lastAvailable = windowBase + window.length - 1

    const { l, m, subLen, coefficients } = this
    // How many outputs fit before we run out of input. Each needs input index
    // floor(position / l) to exist.
    const outputs: number[] = []
    let position = this.phasePosition

    for (;;) {
      const base = Math.floor(position / l)
      if (base > lastAvailable) break
      const phase = position - base * l

      let accumulator = 0
      for (let k = 0; k < subLen; k += 1) {
        const index = base - k - windowBase
        if (index < 0) break
        accumulator += coefficients[phase + k * l]! * window[index]!
      }
      outputs.push(accumulator)
      position += m
    }

    this.phasePosition = position
    this.streamPosition = windowBase + window.length
    this.history = window.slice(window.length - historyLen)

    const out = new Int16Array(outputs.length)
    for (let i = 0; i < outputs.length; i += 1) out[i] = clampSample(outputs[i]!)
    return out
  }
}

/** `from === to` returns a resampler that copies. Callers do not branch. */
export function createResampler(from: SampleRate, to: SampleRate): Resampler {
  return new Resampler({ from, to })
}
