/**
 * Half-open interval algebra, `[start, end)`, over epoch milliseconds.
 *
 * Half-open is not a style preference, it is the same decision the database makes.
 * MASTER-PLAN 4.3 gives the exclusion constraint `'[)'` bounds so that 15:00-16:00 and
 * 16:00-17:00 do not overlap, because back-to-back bookings are the normal case. If the
 * availability arithmetic used closed intervals it would refuse to offer slots the
 * database is perfectly willing to accept, and the two layers would disagree about what
 * "free" means.
 *
 * Every function here treats an interval with `end <= start` as empty and drops it, so
 * a degenerate window from an intersection never reaches the candidate loop.
 */

export interface Interval {
  /** Inclusive. Epoch milliseconds. */
  readonly start: number
  /** Exclusive. Epoch milliseconds. */
  readonly end: number
}

export function interval(start: number, end: number): Interval {
  return { start, end }
}

export function isEmpty(a: Interval): boolean {
  return a.end <= a.start
}

export function durationMs(a: Interval): number {
  return Math.max(0, a.end - a.start)
}

/**
 * True when the two share at least one instant. Touching endpoints do not overlap.
 *
 * An empty interval overlaps nothing, including an interval it sits inside: `[10, 10)`
 * is the empty set, and the empty set intersects nothing. Without the guard,
 * `subtract(window, emptyCut)` would split a perfectly good window in two at the point
 * of the zero-length cut.
 */
export function overlaps(a: Interval, b: Interval): boolean {
  if (isEmpty(a) || isEmpty(b)) return false
  return a.start < b.end && b.start < a.end
}

/** True when `outer` fully contains `inner`. */
export function contains(outer: Interval, inner: Interval): boolean {
  return outer.start <= inner.start && inner.end <= outer.end
}

/** The shared part, or `null` when they only touch or miss entirely. */
export function intersect(a: Interval, b: Interval): Interval | null {
  const start = Math.max(a.start, b.start)
  const end = Math.min(a.end, b.end)
  return end > start ? { start, end } : null
}

/** Every non-empty pairwise intersection. Used for business hours against a schedule. */
export function intersectAll(left: readonly Interval[], right: readonly Interval[]): Interval[] {
  const result: Interval[] = []
  for (const a of left) {
    for (const b of right) {
      const shared = intersect(a, b)
      if (shared !== null) result.push(shared)
    }
  }
  return sortByStart(result)
}

/** `a` minus `b`. Returns 0, 1, or 2 pieces — a hole in the middle splits it. */
export function subtract(a: Interval, b: Interval): Interval[] {
  if (!overlaps(a, b)) return isEmpty(a) ? [] : [a]

  const pieces: Interval[] = []
  if (b.start > a.start) pieces.push({ start: a.start, end: b.start })
  if (b.end < a.end) pieces.push({ start: b.end, end: a.end })
  return pieces
}

/**
 * `intervals` minus every one of `cuts`. This is how staff time-off is removed from a
 * working window: a half-day off leaves one piece, an appointment-shaped hole in the
 * middle of a shift leaves two.
 */
export function subtractAll(intervals: readonly Interval[], cuts: readonly Interval[]): Interval[] {
  if (cuts.length === 0) return sortByStart([...intervals])

  let remaining = intervals.filter((piece) => !isEmpty(piece))
  for (const cut of cuts) {
    if (isEmpty(cut)) continue
    const next: Interval[] = []
    for (const piece of remaining) next.push(...subtract(piece, cut))
    remaining = next
    if (remaining.length === 0) break
  }
  return sortByStart(remaining)
}

/** Ascending by start, then by end. Stable enough to make output order deterministic. */
export function sortByStart(intervals: Interval[]): Interval[] {
  return intervals.sort((a, b) => a.start - b.start || a.end - b.end)
}

/**
 * Sorts and coalesces. Adjacent intervals merge as well as overlapping ones: `[9,10)`
 * and `[10,11)` become `[9,11)`, which is what a split shift with no actual gap means.
 */
export function mergeOverlapping(intervals: readonly Interval[]): Interval[] {
  const sorted = sortByStart(intervals.filter((a) => !isEmpty(a)).map((a) => ({ ...a })))
  if (sorted.length === 0) return []

  const merged: Interval[] = []
  let current = sorted[0] as Interval

  for (let index = 1; index < sorted.length; index += 1) {
    const next = sorted[index] as Interval
    if (next.start <= current.end) {
      current = { start: current.start, end: Math.max(current.end, next.end) }
    } else {
      merged.push(current)
      current = next
    }
  }
  merged.push(current)
  return merged
}

/**
 * The first index whose `end` is strictly after `at`.
 *
 * **Precondition: the array is disjoint and sorted** — the output of
 * `mergeOverlapping`, not a raw list. Ends are only monotonic once the overlaps are
 * gone, and a binary search on a non-monotonic key silently returns the wrong index
 * rather than failing, which would read as a phantom free slot on someone's calendar.
 *
 * The availability scan walks candidates in increasing order, so it carries one pointer
 * forward per staff member instead of rescanning the busy list per candidate. This is
 * the search that seeds that pointer.
 */
export function firstEndingAfter(sorted: readonly Interval[], at: number): number {
  let low = 0
  let high = sorted.length

  while (low < high) {
    const mid = (low + high) >>> 1
    if ((sorted[mid] as Interval).end <= at) low = mid + 1
    else high = mid
  }
  return low
}
