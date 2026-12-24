/**
 * Synthetic speech for `MockSpeechEngine`.
 *
 * VOICE.md §1.4 calls the mock engine "text in / synthetic tone out". A pure sine would
 * do for a unit test and would be useless for the thing the mock actually has to prove:
 * that barge-in cuts the agent off mid-sentence, within 200 ms, and that what the caller
 * heard matches what the model thinks it said. Both of those need audio with a *real
 * duration* and an audible syllable structure, so a human listening on `/dev/call` can
 * hear exactly where the cut landed.
 *
 * So this generates a formant-ish babble: a glottal pulse train at a drifting pitch,
 * two resonant formants, and an amplitude envelope with one syllable per ~180 ms and a
 * pause at every sentence boundary. It is unmistakably not speech, and it is
 * unmistakably the right length and shape.
 *
 * Duration comes from the text at 2.8 words per second, which is a natural phone
 * speaking rate. That is what makes `speakingRate` and the latency numbers on the dev
 * page mean something.
 */

import { clampSample } from './pcm'
import type { SampleRate } from './types'

/** Words per second at rate 1.0. A relaxed receptionist, not a newsreader. */
export const WORDS_PER_SECOND = 2.8
const SYLLABLE_MS = 180
const MIN_DURATION_MS = 260

export interface SynthOptions {
  readonly sampleRate: SampleRate
  /** 0.5-2.0. Scales duration inversely. */
  readonly speakingRate?: number
  /** Base pitch in Hz. 190 reads as a woman's voice, 110 as a man's. */
  readonly pitchHz?: number
  /** Peak amplitude, 0-1. Telephony runs hot; 0.28 leaves headroom for the resampler. */
  readonly amplitude?: number
}

export function spokenDurationMs(text: string, speakingRate = 1): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length
  const base = (Math.max(1, words) / WORDS_PER_SECOND) * 1000
  return Math.max(MIN_DURATION_MS, Math.round(base / Math.max(0.5, speakingRate)))
}

/**
 * A deterministic hash of the text, used to seed the pitch contour.
 *
 * Deterministic on purpose: the same sentence produces the same waveform every run, so
 * an audio assertion in a test is stable and a regression in the framer shows up as a
 * changed byte rather than as noise.
 */
function seedOf(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) / 4294967295
}

export function synthesizeSpeech(text: string, options: SynthOptions): Int16Array {
  const { sampleRate } = options
  const durationMs = spokenDurationMs(text, options.speakingRate ?? 1)
  const sampleCount = Math.round((sampleRate * durationMs) / 1000)
  const out = new Int16Array(sampleCount)

  const seed = seedOf(text)
  const basePitch = options.pitchHz ?? 190
  const amplitude = (options.amplitude ?? 0.28) * 32767
  const syllableSamples = Math.max(1, Math.round((sampleRate * SYLLABLE_MS) / 1000))

  // Two formants roughly where a neutral vowel sits. Fixed, because sweeping them turns
  // the babble into something people mistake for a fault in the codec.
  const formantOne = 620
  const formantTwo = 1180

  let phase = 0
  for (let i = 0; i < sampleCount; i += 1) {
    const progress = i / sampleCount
    // Pitch drifts down across the utterance the way a declarative sentence does.
    const pitch = basePitch * (1 + 0.12 * Math.sin(seed * 6.28 + progress * 3.1) - 0.18 * progress)
    phase += (2 * Math.PI * pitch) / sampleRate
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI

    const syllablePhase = (i % syllableSamples) / syllableSamples
    // Raised-cosine per syllable, so consecutive syllables are separated by a real dip
    // rather than by a discontinuity that would click.
    const envelope = 0.5 - 0.5 * Math.cos(2 * Math.PI * syllablePhase)
    // A slow fade at both ends of the whole utterance.
    const fade = Math.min(1, progress * 24, (1 - progress) * 24)

    const glottal = Math.sin(phase) + 0.4 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase)
    const resonance =
      0.6 * Math.sin((2 * Math.PI * formantOne * i) / sampleRate) +
      0.25 * Math.sin((2 * Math.PI * formantTwo * i) / sampleRate)

    out[i] = clampSample(amplitude * envelope * fade * (0.7 * glottal + 0.3 * resonance * glottal))
  }
  return out
}

/**
 * The static fallback audio for failure-ladder level 6.
 *
 * MASTER-PLAN 5.7 is explicit that level 6 must not go through TTS: "if TTS is what
 * broke, generating the apology with TTS will also fail." This produces the bytes for
 * the file, once, at build time — not at failure time.
 */
export function fallbackTone(sampleRate: SampleRate, durationMs: number): Int16Array {
  const sampleCount = Math.round((sampleRate * durationMs) / 1000)
  const out = new Int16Array(sampleCount)
  for (let i = 0; i < sampleCount; i += 1) {
    const progress = i / sampleCount
    const fade = Math.min(1, progress * 30, (1 - progress) * 30)
    const tone = Math.sin((2 * Math.PI * 440 * i) / sampleRate)
    out[i] = clampSample(0.2 * 32767 * fade * tone)
  }
  return out
}
