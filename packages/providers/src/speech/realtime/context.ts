/**
 * Context trimming: keep the last N turns, summarise everything older.
 *
 * MASTER-PLAN 6.3 is blunt about why this is not an optimisation: "each turn reprocesses
 * growing context", and uncached long calls run $0.18-$0.46/min against $0.05-$0.11/min
 * cached. A ten-minute call at thirty turns re-sends the first exchange thirty times.
 *
 * The trimmer is deliberately dumb about *what* it summarises — it concatenates the
 * dropped turns into a compact running note. Nothing here calls a model: a summarisation
 * request on the critical path would cost more latency than the trimming saves, and the
 * post-call summary job in `apps/worker` is where a good summary belongs.
 */

export interface TrimmerOptions {
  /** Turns kept verbatim in the model's context. */
  readonly keepTurns?: number
  /** Characters of running summary retained. Older text falls off the front. */
  readonly summaryBudget?: number
}

export const DEFAULT_KEEP_TURNS = 12
export const DEFAULT_SUMMARY_BUDGET = 1_200

interface Recorded {
  readonly itemId: string
  readonly role: 'assistant' | 'caller'
  readonly text: string
}

export class ContextTrimmer {
  private readonly keepTurns: number
  private readonly summaryBudget: number
  private readonly items: Recorded[] = []
  private dropped: string[] = []

  constructor(options: TrimmerOptions = {}) {
    this.keepTurns = options.keepTurns ?? DEFAULT_KEEP_TURNS
    this.summaryBudget = options.summaryBudget ?? DEFAULT_SUMMARY_BUDGET
  }

  note(itemId: string, role: 'assistant' | 'caller', text: string): void {
    if (itemId.length === 0 || text.trim().length === 0) return
    this.items.push({ itemId, role, text })
  }

  /**
   * Item ids the caller should delete, oldest first. Each is returned once.
   *
   * Folding them into the summary happens here rather than at delete time so that a
   * failed delete does not lose the content — the summary is written before the item is
   * asked to go away.
   */
  itemsToDrop(): readonly string[] {
    const excess = this.items.length - this.keepTurns
    if (excess <= 0) return []
    const drop = this.items.splice(0, excess)
    for (const item of drop) {
      this.dropped.push(`${item.role === 'caller' ? 'Caller' : 'Agent'}: ${item.text}`)
    }
    this.compact()
    return drop.map((item) => item.itemId)
  }

  /** The running summary, for a reconnect's `AgentSession.summary`. */
  get summary(): string | null {
    return this.dropped.length === 0 ? null : this.dropped.join('\n')
  }

  get keptTurns(): number {
    return this.items.length
  }

  private compact(): void {
    let total = this.dropped.reduce((sum, line) => sum + line.length + 1, 0)
    while (total > this.summaryBudget && this.dropped.length > 1) {
      const removed = this.dropped.shift()
      total -= (removed?.length ?? 0) + 1
    }
  }
}
