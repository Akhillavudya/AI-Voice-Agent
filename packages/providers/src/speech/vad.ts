/**
 * The energy VAD the mock engine uses, with the three guards from VOICE.md §5.3.
 *
 * A hosted speech-to-speech model does this server-side, which is a large part of why
 * `RealtimeS2SEngine` is the v1 default (ADR-004). The mock has to do it itself, and the
 * guards are not optional there either — without them the agent cuts itself off on its
 * own echo, which on a phone line is loud enough to trip any naive threshold:
 *
 *   - ignore inbound energy for the first ~150 ms after starting to speak,
 *   - require ~120 ms of continuous speech before declaring a turn started,
 *   - require a real silence hangover before declaring it stopped, so a breath between
 *     clauses is not an end of turn.
 */

import { rmsLevel } from '../audio/types'
import type { AudioFrame } from '../audio/types'

export interface VadOptions {
  /** RMS, 0-1. 0.02 sits above line noise and below any real utterance. */
  readonly threshold?: number
  /** Continuous speech required before `speechStarted`. */
  readonly onsetMs?: number
  /** Continuous silence required before `speechStopped`. The endpointer's whole budget. */
  readonly hangoverMs?: number
  /** Echo guard: inbound energy is ignored for this long after the agent starts talking. */
  readonly echoGuardMs?: number
}

export const DEFAULT_VAD: Required<VadOptions> = {
  threshold: 0.02,
  onsetMs: 120,
  hangoverMs: 400,
  echoGuardMs: 150,
}

export type VadEvent = 'started' | 'stopped' | null

export class EnergyVad {
  private readonly options: Required<VadOptions>
  private speaking = false
  private voicedMs = 0
  private silentMs = 0
  private agentStartedSpeakingAt: number | null = null

  constructor(options: VadOptions = {}) {
    this.options = { ...DEFAULT_VAD, ...options }
  }

  get isSpeaking(): boolean {
    return this.speaking
  }

  /** Called when the agent begins an utterance, so the echo guard can arm. */
  noteAgentSpeaking(atMs: number): void {
    this.agentStartedSpeakingAt = atMs
  }

  noteAgentSilent(): void {
    this.agentStartedSpeakingAt = null
  }

  reset(): void {
    this.speaking = false
    this.voicedMs = 0
    this.silentMs = 0
  }

  /** Feed one frame. Returns a transition, or null when nothing changed. */
  push(frame: AudioFrame, nowMs: number): VadEvent {
    const durationMs = (frame.pcm.length / frame.sampleRate) * 1000
    const guardedUntil =
      this.agentStartedSpeakingAt === null
        ? null
        : this.agentStartedSpeakingAt + this.options.echoGuardMs
    if (guardedUntil !== null && nowMs < guardedUntil) return null

    const voiced = rmsLevel(frame.pcm) >= this.options.threshold

    if (voiced) {
      this.voicedMs += durationMs
      this.silentMs = 0
      if (!this.speaking && this.voicedMs >= this.options.onsetMs) {
        this.speaking = true
        return 'started'
      }
      return null
    }

    this.silentMs += durationMs
    if (this.speaking && this.silentMs >= this.options.hangoverMs) {
      this.speaking = false
      this.voicedMs = 0
      return 'stopped'
    }
    if (!this.speaking) this.voicedMs = 0
    return null
  }
}
