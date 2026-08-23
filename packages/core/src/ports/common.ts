/**
 * The small ports every core service needs: a clock, an id source, a token source, and
 * a unit of work.
 *
 * These exist so `packages/core` can be tested without a database, a timer, or a random
 * number generator — CLAUDE.md rule 4. A test injects a frozen clock and a counting id
 * source and gets a deterministic assertion; production injects `Date.now` and
 * `crypto`.
 */

/** Time, injected. Nothing in core calls `Date.now()` directly. */
export interface Clock {
  now(): Date
}

/** The production clock. Every other implementation belongs in a test. */
export const systemClock: Clock = {
  now: () => new Date(),
}

/** A frozen clock. Exported from core because half the tests in the repo want one. */
export function fixedClock(at: Date | string | number): Clock {
  const instant = new Date(at)
  return { now: () => new Date(instant.getTime()) }
}

/** UUIDs for rows core creates. The adapter usually defers to the database default. */
export interface IdGenerator {
  next(): string
}

/**
 * Opaque hold tokens.
 *
 * Separate from `IdGenerator` on purpose: a hold token leaves the building. It is
 * handed to the model, which may repeat it, log it, or hallucinate near-misses of it.
 * DATABASE.md 5.4 requires 128 bits of unguessable randomness that is *not* the row id,
 * so the model never holds a database identifier it could enumerate.
 */
export interface TokenGenerator {
  next(): string
}

/**
 * A transaction boundary, named for what it means rather than for Prisma.
 *
 * `packages/db` implements this over `withTenant`, which is already a transaction. Core
 * never sees a client; it asks for atomicity and gets it. Nested calls must join the
 * open transaction rather than opening a second one — booking calls `consumeHold`
 * inside its own unit of work and neither should have to know which is outermost.
 */
export interface UnitOfWork {
  run<T>(businessId: string, fn: () => Promise<T>): Promise<T>
}

/**
 * Raised by a repository when the database rejected a write because the slot is taken.
 *
 * The adapter in `packages/db` maps SQLSTATE 23P01 onto this. Core never sees a
 * SQLSTATE, and `packages/core` never imports Prisma to recognise one — which is the
 * whole point of the port.
 */
export interface SlotConflict {
  readonly slotConflict: true
}

export function isSlotConflict(error: unknown): error is SlotConflict {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { slotConflict?: unknown }).slotConflict === true
  )
}

/** Cursor paging, shared by every list endpoint core exposes. */
export interface Page<T> {
  readonly items: readonly T[]
  readonly nextCursor: string | null
}

export interface PageRequest {
  readonly limit?: number
  readonly cursor?: string | null
}
