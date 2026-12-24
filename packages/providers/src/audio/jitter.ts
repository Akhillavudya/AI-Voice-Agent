/**
 * The inbound jitter buffer, VOICE.md §4.3.
 *
 * 80 ms by default. Too small and network jitter produces gaps in what the engine hears,
 * which its VAD reads as end-of-turn — the agent starts talking over a caller who never
 * stopped. Too large and every turn pays the latency.
 *
 * The buffer absorbs jitter; it does not conceal loss. On a genuine gap it inserts
 * silence of exactly the right length and keeps the timeline honest. It never stretches
 * or repeats the previous frame, because the engine's endpointer is looking at this
 * signal to decide the caller has stopped talking, and a repeated frame is a plausible
 * enough vowel to keep it waiting.
 */

import { samplesForMs, type AudioFrame, type SampleRate } from './types'

export const DEFAULT_JITTER_MS = 80

export interface JitterBufferOptions {
  readonly sampleRate: SampleRate
  /** Playout delay. VOICE.md §4.3 says 60-100 ms; the default is 80. */
  readonly targetMs?: number
  /** Timeline granularity. Must match the provider's frame size. */
  readonly frameMs?: number
}

export interface JitterStats {
  /** Timeline slots that arrived with nothing in them and were filled with silence. */
  readonly lost: number
  /** Frames that arrived after their slot had already been emitted. Dropped. */
  readonly late: number
  readonly delivered: number
  /** How much audio is sitting in the buffer waiting for its slot. */
  readonly depthMs: number
}

export class JitterBuffer {
  private readonly sampleRate: SampleRate
  private readonly targetMs: number
  private readonly frameMs: number
  private readonly pending = new Map<number, AudioFrame>()
  private nextSlotMs: number | null = null
  private lost = 0
  private late = 0
  private delivered = 0

  constructor(options: JitterBufferOptions) {
    this.sampleRate = options.sampleRate
    this.targetMs = options.targetMs ?? DEFAULT_JITTER_MS
    this.frameMs = options.frameMs ?? 20
  }

  get stats(): JitterStats {
    return {
      lost: this.lost,
      late: this.late,
      delivered: this.delivered,
      depthMs: this.pending.size * this.frameMs,
    }
  }

  /**
   * Queue a frame against the media timeline.
   *
   * The slot is derived from the frame's own `timestampMs`, not from arrival order:
   * out-of-order delivery is the thing a jitter buffer exists for, and sequencing by
   * arrival would defeat it.
   */
  push(frame: AudioFrame): void {
    const slot = this.slotOf(frame.timestampMs)
    // Until the first frame is handed on, the timeline origin is still negotiable: a
    // stream whose very first two frames arrive swapped should not permanently lose one.
    if (this.nextSlotMs === null || (this.delivered === 0 && this.lost === 0)) {
      this.nextSlotMs = this.nextSlotMs === null ? slot : Math.min(this.nextSlotMs, slot)
    }
    if (slot < this.nextSlotMs) {
      this.late += 1
      return
    }
    this.pending.set(slot, frame)
  }

  /**
   * Everything whose playout time has arrived, in timeline order, gaps filled.
   *
   * `nowMs` is on the same monotonic clock as the frames' `timestampMs`.
   *
   * A gap is only ever filled *between* frames that exist. When the buffer runs dry the
   * timeline stops rather than spooling silence forever: a stalled socket is not a
   * 30-second pause the caller took, and manufacturing one would tell the engine's
   * endpointer something that never happened. A real telephony stream sends frames
   * continuously, silence included, so this only bites when the transport is broken —
   * and a broken transport is the session's problem, not the buffer's.
   */
  drain(nowMs: number): AudioFrame[] {
    if (this.nextSlotMs === null) return []
    const out: AudioFrame[] = []
    const highestPending = this.highestPendingSlot()
    if (highestPending === null) return out
    const releaseBefore = Math.min(nowMs - this.targetMs, highestPending)
    let slot = this.nextSlotMs

    while (slot <= releaseBefore) {
      const frame = this.pending.get(slot)
      this.pending.delete(slot)
      if (frame === undefined) {
        this.lost += 1
        out.push({
          pcm: new Int16Array(samplesForMs(this.sampleRate, this.frameMs)),
          sampleRate: this.sampleRate,
          timestampMs: slot,
        })
      } else {
        this.delivered += 1
        out.push(frame)
      }
      slot += this.frameMs
    }
    this.nextSlotMs = slot
    return out
  }

  /** Everything still buffered, in order, with no further waiting. Called on close. */
  flush(): AudioFrame[] {
    const slots = [...this.pending.keys()].sort((a, b) => a - b)
    const out = slots.map((slot) => this.pending.get(slot)!)
    this.pending.clear()
    this.delivered += out.length
    return out
  }

  clear(): void {
    this.pending.clear()
  }

  private slotOf(timestampMs: number): number {
    return Math.round(timestampMs / this.frameMs) * this.frameMs
  }

  private highestPendingSlot(): number | null {
    let highest: number | null = null
    for (const slot of this.pending.keys()) {
      if (highest === null || slot > highest) highest = slot
    }
    return highest
  }
}
