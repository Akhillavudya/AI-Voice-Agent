/**
 * Transcript buffering: batched to the database every three seconds, never per delta.
 *
 * The schema comment says it outright — "written in batches every 3 seconds, not per
 * delta. A crash loses <= 3 s." A write per delta is ~10 inserts a second per call, which
 * on twenty concurrent calls is 200 write transactions a second to record something
 * nobody reads until the call is over.
 *
 * The one thing it must get right beyond batching is **upsert by turn**. Barge-in
 * corrects an assistant turn to what the caller actually heard, and the correction
 * arrives after the original. Keying by the engine's `turnId` means the corrected text
 * replaces the composed one; appending would leave the call detail screen showing a
 * sentence nobody ever heard.
 */

import type { TranscriptRepository, TranscriptRole, TranscriptSegmentRow } from '@nova/core'

export const FLUSH_INTERVAL_MS = 3_000

export interface BufferedSegment {
  readonly turnId: string
  readonly role: TranscriptRole
  readonly text: string
  readonly startedMs: number
  readonly endedMs: number | null
  readonly turnLatencyMs: number | null
  readonly toolName: string | null
}

export interface TranscriptBufferOptions {
  readonly repository: TranscriptRepository
  readonly businessId: string
  readonly callId: string
  readonly intervalMs?: number
  readonly onError?: (error: unknown) => void
  readonly setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>
  readonly clearTimer?: (handle: ReturnType<typeof setInterval>) => void
}

export class TranscriptBuffer {
  private readonly options: TranscriptBufferOptions
  /** turnId → the row as it currently stands. Insertion order is transcript order. */
  private readonly pending = new Map<string, BufferedSegment>()
  /** turnId → the `seq` it was assigned. Stable across corrections. */
  private readonly seqByTurn = new Map<string, number>()
  /** turnId → the row as last written, so a late latency can be stamped onto it. */
  private readonly lastByTurn = new Map<string, BufferedSegment>()
  private nextSeq = 1
  private timer: ReturnType<typeof setInterval> | null = null
  private flushing: Promise<void> | null = null

  constructor(options: TranscriptBufferOptions) {
    this.options = options
  }

  get pendingCount(): number {
    return this.pending.size
  }

  /** The `seq` a turn was given, for tests and for the dev page's ordering. */
  seqOf(turnId: string): number | undefined {
    return this.seqByTurn.get(turnId)
  }

  start(): void {
    if (this.timer !== null) return
    const setTimer = this.options.setTimer ?? ((fn, ms) => setInterval(fn, ms))
    this.timer = setTimer(() => {
      void this.flush()
    }, this.options.intervalMs ?? FLUSH_INTERVAL_MS)
    // Never hold the process open for a transcript flush.
    this.timer.unref?.()
  }

  /**
   * Record or correct a turn.
   *
   * A turn keeps the `seq` it was first given even when its text changes, so the
   * transcript stays in the order it was spoken rather than jumping when a correction
   * lands.
   */
  record(segment: BufferedSegment): void {
    if (!this.seqByTurn.has(segment.turnId)) {
      this.seqByTurn.set(segment.turnId, this.nextSeq)
      this.nextSeq += 1
    }
    // A correction carries no measurement of its own, and a barge-in produces one for
    // every interrupted turn. Letting it through would blank the latency on exactly the
    // turns worth looking at — the long ones the caller cut off.
    const previous = this.lastByTurn.get(segment.turnId)
    const merged: BufferedSegment =
      segment.turnLatencyMs === null && previous?.turnLatencyMs != null
        ? { ...segment, turnLatencyMs: previous.turnLatencyMs }
        : segment

    this.pending.set(segment.turnId, merged)
    this.lastByTurn.set(segment.turnId, merged)
  }

  /**
   * Attach a turn latency to a turn that is already recorded.
   *
   * The engine emits an assistant turn's *text* before the audio that says it, and the
   * clock stops at the first byte on the socket — so the measurement always arrives after
   * the row exists. Stamping in place keeps `turn_latency_ms` on the turn it measures
   * instead of on whichever turn happens to be written next.
   *
   * Returns the updated row, or null for a turn this buffer has never seen.
   */
  stampLatency(turnId: string, latencyMs: number): BufferedSegment | null {
    const current = this.pending.get(turnId) ?? this.lastByTurn.get(turnId)
    if (current === undefined) return null
    const updated: BufferedSegment = { ...current, turnLatencyMs: Math.round(latencyMs) }
    this.record(updated)
    return updated
  }

  /**
   * Writes everything buffered.
   *
   * Serialised against itself: two overlapping flushes would race on the same
   * `(call_id, seq)` upsert, and losing that race means a correction is silently undone
   * by a slower write carrying the older text.
   */
  async flush(): Promise<void> {
    if (this.flushing !== null) return this.flushing
    if (this.pending.size === 0) return
    const batch = [...this.pending.entries()]
    this.pending.clear()

    const rows: TranscriptSegmentRow[] = batch.map(([turnId, segment]) => ({
      callId: this.options.callId,
      seq: this.seqByTurn.get(turnId) ?? 0,
      role: segment.role,
      text: segment.text,
      startedMs: Math.round(segment.startedMs),
      endedMs: segment.endedMs === null ? null : Math.round(segment.endedMs),
      turnLatencyMs: segment.turnLatencyMs === null ? null : Math.round(segment.turnLatencyMs),
      toolName: segment.toolName,
    }))

    this.flushing = (async () => {
      try {
        await this.options.repository.append(this.options.businessId, rows)
      } catch (error: unknown) {
        // Put them back. A transcript lost to a transient database blip is a call the
        // owner cannot review, and the next tick is three seconds away.
        for (const [turnId, segment] of batch) {
          if (!this.pending.has(turnId)) this.pending.set(turnId, segment)
        }
        this.options.onError?.(error)
      } finally {
        this.flushing = null
      }
    })()
    return this.flushing
  }

  /** Stops the timer and writes what is left. Called on close, before finalisation. */
  async stop(): Promise<void> {
    if (this.timer !== null) {
      const clearTimer = this.options.clearTimer ?? ((handle) => clearInterval(handle))
      clearTimer(this.timer)
      this.timer = null
    }
    await this.flush()
  }
}
