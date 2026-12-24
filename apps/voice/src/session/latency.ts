/**
 * Turn latency, VOICE.md §6.1.
 *
 * "The turn clock starts at `onSpeechStopped` and stops at the first outbound byte
 * written to the socket."
 *
 * Both halves of that sentence are load-bearing and both are easy to get wrong in a way
 * that produces a flattering number:
 *
 *   - **Start at speech-stopped, not at the first inbound frame.** The caller talking for
 *     four seconds is not latency.
 *   - **Stop at the first byte *written to the socket*, not at the first byte the engine
 *     produced.** The framer and the pacer are inside the budget. Measuring at the engine
 *     boundary hides the two stages this codebase is actually responsible for.
 *
 * A filler does not stop the clock. If it did, every slow turn would record 800 ms and
 * the P95 alert would never fire — which is precisely the regression the instrumentation
 * exists to catch.
 */

export interface TurnLatency {
  readonly turnIndex: number
  readonly latencyMs: number
  readonly hadFiller: boolean
  readonly toolCalls: number
}

export class LatencyTracker {
  private readonly now: () => number
  private startedAt: number | null = null
  private fillerSpoken = false
  private toolCalls = 0
  private turnIndex = 0
  private readonly turns: TurnLatency[] = []
  /** The latency for the turn currently being spoken, awaiting a transcript to attach to. */
  private pending: TurnLatency | null = null

  constructor(now: () => number = () => Date.now()) {
    this.now = now
  }

  get samples(): readonly TurnLatency[] {
    return this.turns
  }

  /** The caller stopped speaking. */
  startTurn(): void {
    this.startedAt = this.now()
    this.fillerSpoken = false
    this.toolCalls = 0
    this.pending = null
  }

  noteFiller(): void {
    this.fillerSpoken = true
  }

  noteToolCall(): void {
    this.toolCalls += 1
  }

  /**
   * The first outbound byte for this turn just hit the socket. Returns the measurement,
   * or null when there was no open turn — an unsolicited greeting has no caller turn
   * before it and must not record a latency of "time since the socket opened".
   */
  firstByte(): TurnLatency | null {
    if (this.startedAt === null) return null
    const measured: TurnLatency = {
      turnIndex: this.turnIndex,
      latencyMs: this.now() - this.startedAt,
      hadFiller: this.fillerSpoken,
      toolCalls: this.toolCalls,
    }
    this.turnIndex += 1
    this.startedAt = null
    this.turns.push(measured)
    this.pending = measured
    return measured
  }

  /**
   * The latency to stamp on the assistant transcript row about to be written, consumed
   * once so a corrected turn does not claim the number twice.
   */
  takePending(): number | null {
    const value = this.pending?.latencyMs ?? null
    this.pending = null
    return value === null ? null : Math.round(value)
  }

  percentile(p: number): number | null {
    if (this.turns.length === 0) return null
    const sorted = [...this.turns].map((turn) => turn.latencyMs).sort((a, b) => a - b)
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
    return Math.round(sorted[index] ?? 0)
  }

  summary(): { readonly count: number; readonly p50: number | null; readonly p95: number | null } {
    return { count: this.turns.length, p50: this.percentile(50), p95: this.percentile(95) }
  }
}
