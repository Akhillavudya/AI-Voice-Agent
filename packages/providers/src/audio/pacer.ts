/**
 * The outbound pacer, VOICE.md §4.2 and §5.2.
 *
 * Do not dump a five-second response into the socket as fast as it is generated. Send
 * one chunk every `chunkMs`, driven by a timer, so that barge-in has something left to
 * cancel — you cannot un-send what has already been sent — and so the provider's own
 * buffer stays shallow and its playback stays close to real time.
 *
 * A small lead is desirable: ~200 ms in flight means a scheduler hiccup does not create
 * a gap. More than ~400 ms and barge-in starts feeling laggy.
 *
 * The pacer is also where `playedMs` comes from, which is the number barge-in needs to
 * truncate the engine's context correctly. Two estimates, and the better one wins:
 *
 *   - **Mark acknowledgements.** Exotel and Twilio echo a `mark` back when the audio
 *     before it has drained. The last acknowledged mark is a provider-confirmed playback
 *     position, and it is exact.
 *   - **Wall clock, capped by bytes sent.** The provider plays in real time, so what has
 *     been played is the time elapsed since playback started — but never more than we
 *     actually handed it. Being pessimistic here is safe; being optimistic is the bug in
 *     VOICE.md §5.1.
 */

export type TimerHandle = ReturnType<typeof setTimeout>

export interface PacerOptions {
  /** Milliseconds of audio in one chunk. ~100 for Exotel. */
  readonly chunkMs: number
  /** How much audio to keep in flight. 200 ms default (VOICE.md §4.2). */
  readonly leadMs?: number
  readonly send: (chunk: Uint8Array, markName: string | null) => void
  /** True when the provider echoes marks, so `playedMs` can use them. */
  readonly useMarks?: boolean
  /** Fires when the last queued chunk has finished playing. Drives SPEAKING -> IDLE. */
  readonly onDrained?: () => void
  readonly now?: () => number
  readonly setTimer?: (fn: () => void, ms: number) => TimerHandle
  readonly clearTimer?: (handle: TimerHandle) => void
}

export const DEFAULT_LEAD_MS = 200

interface QueuedChunk {
  readonly bytes: Uint8Array
  readonly markName: string
}

export class OutboundPacer {
  private readonly options: PacerOptions
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => TimerHandle
  private readonly clearTimer: (handle: TimerHandle) => void
  private readonly queue: QueuedChunk[] = []
  private timer: TimerHandle | null = null
  private sentMs = 0
  private ackedMs = 0
  private readonly markMs = new Map<string, number>()
  private utteranceStartedAt: number | null = null
  private markSeq = 0

  constructor(options: PacerOptions) {
    this.options = options
    this.now = options.now ?? ((): number => Date.now())
    this.setTimer = options.setTimer ?? ((fn, ms): TimerHandle => setTimeout(fn, ms))
    this.clearTimer = options.clearTimer ?? ((handle): void => clearTimeout(handle))
  }

  get queuedChunks(): number {
    return this.queue.length
  }

  /** True while there is audio queued or still draining at the provider. */
  get isSpeaking(): boolean {
    return this.utteranceStartedAt !== null
  }

  /** Audio handed to the socket for the current utterance. */
  get sentMilliseconds(): number {
    return this.sentMs
  }

  enqueue(chunks: readonly Uint8Array[]): void {
    for (const bytes of chunks) {
      this.markSeq += 1
      this.queue.push({ bytes, markName: `nova-${this.markSeq}` })
    }
    this.pump()
  }

  /**
   * The provider echoed a mark: everything up to it has drained out of its buffer.
   * Exact, and better than any estimate we can make from here.
   */
  acknowledgeMark(name: string): void {
    const at = this.markMs.get(name)
    if (at === undefined) return
    this.markMs.delete(name)
    if (at > this.ackedMs) this.ackedMs = at
  }

  /**
   * Milliseconds of the current utterance the caller has actually heard.
   *
   * Never more than what was sent, and never more than real time allows.
   */
  playedMs(): number {
    if (this.utteranceStartedAt === null) return 0
    const elapsed = this.now() - this.utteranceStartedAt
    const estimate = Math.max(0, Math.min(this.sentMs, elapsed))
    return this.options.useMarks === true ? Math.max(this.ackedMs, estimate) : estimate
  }

  /** How far ahead of real-time playback we are. Kept near `leadMs`. */
  inFlightMs(): number {
    if (this.utteranceStartedAt === null) return 0
    return Math.max(0, this.sentMs - (this.now() - this.utteranceStartedAt))
  }

  /**
   * Barge-in step 1: cancel the timer and discard the queue. Returns the ms of audio
   * thrown away, which is only useful for logging — the caller never heard it.
   */
  clear(): number {
    const discarded = this.queue.length * this.options.chunkMs
    this.queue.length = 0
    this.stopTimer()
    this.resetUtterance()
    return discarded
  }

  stop(): void {
    this.clear()
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer)
      this.timer = null
    }
  }

  private resetUtterance(): void {
    this.utteranceStartedAt = null
    this.sentMs = 0
    this.ackedMs = 0
    this.markMs.clear()
  }

  private pump(): void {
    if (this.timer !== null) return
    this.drain()
  }

  private drain(): void {
    this.timer = null
    const lead = this.options.leadMs ?? DEFAULT_LEAD_MS

    while (this.queue.length > 0 && this.inFlightMs() < lead) {
      const chunk = this.queue.shift()!
      if (this.utteranceStartedAt === null) this.utteranceStartedAt = this.now()
      this.sentMs += this.options.chunkMs
      this.markMs.set(chunk.markName, this.sentMs)
      this.options.send(chunk.bytes, this.options.useMarks === true ? chunk.markName : null)
    }

    if (this.queue.length > 0) {
      this.timer = this.setTimer(() => this.drain(), this.options.chunkMs)
      return
    }

    // Nothing left to send. Wake once when the last chunk should have finished playing,
    // so `isSpeaking` goes false at the right moment rather than instantly — the
    // difference is the whole reason there is anything left for barge-in to cancel.
    const remaining = this.inFlightMs()
    if (remaining > 0) {
      this.timer = this.setTimer(() => {
        this.timer = null
        if (this.queue.length > 0) this.drain()
        else this.finishUtterance()
      }, remaining)
      return
    }
    if (this.utteranceStartedAt !== null) this.finishUtterance()
  }

  private finishUtterance(): void {
    this.resetUtterance()
    this.options.onDrained?.()
  }
}
