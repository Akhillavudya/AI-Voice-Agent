/**
 * The two-phase hold, MASTER-PLAN 5.4.
 *
 * A voice caller cannot be offered a time and then told, four seconds later when they
 * say "yes", that it went. So `check_availability` reserves the three times it is about
 * to speak, and `book_appointment` cashes one of them in. The reservation is a real row
 * with a real exclusion constraint behind it, not a value in a cache.
 *
 * Four things keep an unclaimed hold from becoming a hole in the calendar, and all four
 * are here or in the query that feeds `availability.ts`:
 *
 *   1. `releaseHoldsForCall` runs when the call ends. A caller who hangs up mid-booking
 *      frees the calendar immediately rather than at the end of the TTL.
 *   2. `consumeHold` deletes the call's other holds the moment one is used.
 *   3. `sweepExpired` runs every 60 seconds.
 *   4. `ScheduleRepository.listBusy` filters `expires_at > now()` in SQL, so an expired
 *      hold never suppresses a slot even if its row is still sitting there. MASTER-PLAN
 *      4.3 explains why that filter cannot live in the constraint: a constraint
 *      predicate must be IMMUTABLE and `now()` is only STABLE.
 */

import {
  HoldConsumedError,
  HoldExpiredError,
  HoldMismatchError,
  HoldNotFoundError,
  InvalidInputError,
} from './errors'
import type { Clock, HoldRepository, HoldRow, TokenGenerator, UnitOfWork } from './ports'
import { isSlotConflict } from './ports'

/** MASTER-PLAN 5.4 step 1: "expires_at = now() + 120s". */
export const HOLD_TTL_MS = 120_000

export interface HoldableSlot {
  readonly staffId: string
  readonly startsAt: Date
  readonly endsAt: Date
}

export interface CreateHoldsInput {
  readonly serviceId: string
  /** NULL for a dashboard hold. A hold from a phone call always has one. */
  readonly callId: string | null
  readonly slots: readonly HoldableSlot[]
  /** Defaults to `HOLD_TTL_MS`. Raise it for the dashboard, never for a phone call. */
  readonly ttlMs?: number
}

export interface CreateHoldsResult {
  readonly holds: readonly HoldRow[]
  /**
   * Slots that lost a race to another caller between the availability scan and the
   * insert. Never an error: two of three is a perfectly good answer to give a caller.
   */
  readonly conflicted: readonly HoldableSlot[]
}

type CreateHoldsDeps = {
  readonly holds: HoldRepository
  readonly tokens: TokenGenerator
  readonly clock: Clock
}

/**
 * Reserves each slot for `ttlMs`. Returns the holds that were created.
 *
 * Inserts one at a time on purpose. Between the availability scan and this call — a few
 * milliseconds, but a busy salon at 9am is a few milliseconds of several callers — a
 * different caller may have taken one of the three. A batch insert would roll back all
 * three because of the one, and the agent would tell a caller "nothing is available"
 * while two of the times it just computed were still free. Skipping the loser and
 * returning the winners is what a receptionist would do.
 */
export async function createHolds(
  deps: CreateHoldsDeps,
  businessId: string,
  input: CreateHoldsInput,
): Promise<CreateHoldsResult> {
  const ttlMs = input.ttlMs ?? HOLD_TTL_MS
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new InvalidInputError('ttlMs', 'must be a positive number of milliseconds')
  }

  const expiresAt = new Date(deps.clock.now().getTime() + ttlMs)
  const holds: HoldRow[] = []
  const conflicted: HoldableSlot[] = []

  for (const slot of input.slots) {
    if (slot.endsAt.getTime() <= slot.startsAt.getTime()) {
      throw new InvalidInputError('slot', `${slot.startsAt.toISOString()} does not advance`)
    }

    try {
      holds.push(
        await deps.holds.insert(businessId, {
          staffId: slot.staffId,
          serviceId: input.serviceId,
          callId: input.callId,
          token: deps.tokens.next(),
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          expiresAt,
        }),
      )
    } catch (error: unknown) {
      if (!isSlotConflict(error)) throw error
      conflicted.push(slot)
    }
  }

  return { holds, conflicted }
}

/* ------------------------------------------------------------------ consume */

export interface ConsumeHoldInput {
  readonly token: string
  /**
   * When given, the hold must belong to this call. This is the check that stops one
   * call's token being replayed by another — the model sees hold tokens, and a model
   * that has just been told a token by a caller ("my confirmation code is...") must not
   * be able to spend someone else's reservation.
   */
  readonly callId?: string | null
  /** When given, the hold must be for this service. */
  readonly serviceId?: string
  /** Delete the call's other holds once this one is spent. MASTER-PLAN 5.4 step 4d. */
  readonly releaseSiblings?: boolean
}

type ConsumeHoldDeps = {
  readonly holds: HoldRepository
  readonly clock: Clock
}

/**
 * MASTER-PLAN 5.4 step 4a: lock the hold, reject it if it is spent or stale, mark it
 * consumed, release the call's others.
 *
 * **Must be called inside the caller's `UnitOfWork`.** The `FOR UPDATE` lock only means
 * anything for the life of a transaction, and the whole sequence — check, consume,
 * insert the appointment — has to be atomic or the check is decorative. `booking.ts`
 * is the only caller, and it opens the transaction.
 *
 * The expiry check compares against `now` read once, here. Reading the clock twice
 * inside one decision is how you get a hold that is simultaneously valid and expired.
 */
export async function consumeHold(
  deps: ConsumeHoldDeps,
  businessId: string,
  input: ConsumeHoldInput,
): Promise<HoldRow> {
  const now = deps.clock.now()

  const hold = await deps.holds.findByTokenForUpdate(businessId, input.token)
  // Not-found, not forbidden: a token from another tenant must be indistinguishable
  // from a token that never existed (MASTER-PLAN 4.4).
  if (hold === null) throw new HoldNotFoundError()

  if (hold.consumedAt !== null) throw new HoldConsumedError(hold.consumedAt)
  // `<=` not `<`: a hold whose expiry is exactly now has run out. Half-open intervals
  // everywhere else, half-open here.
  if (hold.expiresAt.getTime() <= now.getTime()) throw new HoldExpiredError(hold.expiresAt)

  if (input.callId !== undefined && input.callId !== null && hold.callId !== input.callId) {
    throw new HoldMismatchError('call')
  }
  if (input.serviceId !== undefined && hold.serviceId !== input.serviceId) {
    throw new HoldMismatchError('service')
  }

  const claimed = await deps.holds.markConsumed(businessId, hold.id, now)
  // The row was locked, so losing here means the lock was not honoured — a repository
  // that forgot its FOR UPDATE, or a caller outside a transaction. Treat it as the race
  // it is rather than pretending the hold is ours.
  if (!claimed) throw new HoldConsumedError(now)

  if (input.releaseSiblings === true && hold.callId !== null) {
    await deps.holds.deleteForCall(businessId, hold.callId, hold.id)
  }

  return { ...hold, consumedAt: now }
}

/* ------------------------------------------------------------------ release */

type ReleaseDeps = { readonly holds: HoldRepository }

/**
 * Drops every live hold belonging to a call. Called when the call ends, whatever the
 * reason — MASTER-PLAN 4.3 mitigation 1.
 *
 * This is the mitigation that matters most, because it is the only one that acts on the
 * actual failure mode: someone rang, was offered three times, and hung up. Without it
 * three slots stay dark for two minutes, and at 9am on a Saturday that is real money.
 */
export async function releaseHoldsForCall(
  deps: ReleaseDeps,
  businessId: string,
  callId: string,
): Promise<number> {
  return deps.holds.deleteForCall(businessId, callId)
}

/* -------------------------------------------------------------------- sweep */

export interface SweepOptions {
  /** Omit to sweep every tenant — the platform cron. See `HoldRepository.deleteExpired`. */
  readonly businessId?: string
  /** Caps one pass so a backlog cannot hold a long transaction open. */
  readonly limit?: number
}

type SweepDeps = { readonly holds: HoldRepository; readonly clock: Clock }

/**
 * Deletes expired unconsumed holds. MASTER-PLAN 5.4 step 6: every 60 seconds.
 *
 * The sweeper is a tidiness measure, not a correctness one. Correctness comes from the
 * `expires_at > now()` filter in the availability query, which means a hold this has not
 * got to yet is already invisible to callers. What the sweeper prevents is the narrower
 * problem in 4.3: an expired row still occupies the exclusion constraint, so until it is
 * gone, nobody else can *hold* that slot — they can still book it.
 */
export async function sweepExpired(deps: SweepDeps, options: SweepOptions = {}): Promise<number> {
  const repositoryOptions: { businessId?: string; limit?: number } = {}
  if (options.businessId !== undefined) repositoryOptions.businessId = options.businessId
  if (options.limit !== undefined) repositoryOptions.limit = options.limit

  return deps.holds.deleteExpired(deps.clock.now(), repositoryOptions)
}

/* ------------------------------------------------------------------ helpers */

type ScopedDeps = { readonly unitOfWork: UnitOfWork }

/**
 * `consumeHold` inside its own transaction, for a caller that is not already in one.
 *
 * Exists so the rule "consumeHold must run in a transaction" has an obvious safe
 * default rather than being a comment people have to remember. `booking.ts` does not
 * use it — it has its own, wider transaction, and nesting joins rather than reopens.
 */
export async function consumeHoldAtomically(
  deps: ConsumeHoldDeps & ScopedDeps,
  businessId: string,
  input: ConsumeHoldInput,
): Promise<HoldRow> {
  return deps.unitOfWork.run(businessId, () => consumeHold(deps, businessId, input))
}
