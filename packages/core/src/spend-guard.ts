/**
 * The spend guard — MASTER-PLAN 6.4.
 *
 * "Before answering any call: check `spend_guards`. If today's minutes or cost exceed
 * the cap, do not connect the AI — play a polite message and forward to the escalation
 * number, or take a voicemail."
 *
 * The failure this exists to prevent is specific and it has happened to every voice AI
 * product that shipped without one: something loops, or a misconfigured number gets
 * scraped by a dialler, and the bill arrives before anyone notices. A guard that only
 * trips *after* the daily total is recorded is too late, so `checkSpendGuard` is called
 * on the answer path, before the media stream is opened.
 *
 * Two design notes worth defending:
 *
 *   - **A missing `spend_guards` row means allow, not deny.** A tenant who never
 *     configured a cap should not have their phone line silently stop working. The cap
 *     is a safety net for the platform, not a licence check.
 *   - **The guard trips at "cap reached", not "cap exceeded".** A tenant who sets a
 *     1000-minute cap expects to be stopped at 1000, not at 1001.
 */

import type { CallRepository, Clock, SpendGuardRepository, SpendGuardRow } from './ports'
import { attempt, type Result } from './result'
import { periodDayFor } from './usage'
import { wallToInstant, type LocalDate } from './time/timezone'
import type { Minor } from './types'

export type SpendGuardDeps = {
  readonly spendGuards: SpendGuardRepository
  readonly calls: CallRepository
  readonly clock: Clock
}

export type SpendGuardVerdict =
  | { readonly allowed: true; readonly usage: SpendUsage }
  | {
      readonly allowed: false
      readonly reason: 'minutes' | 'cost' | 'manual'
      readonly usage: SpendUsage
    }

export interface SpendUsage {
  readonly periodStart: LocalDate
  readonly minutesUsed: number
  readonly minuteCap: number | null
  readonly costMinorUsed: Minor
  readonly costCapMinor: Minor | null
}

/**
 * Decides whether this call may be connected to the AI.
 *
 * Reads today's totals from `calls` rather than from `usage_records`, deliberately.
 * `usage_records` is written when a call *ends*, so during a runaway — twenty
 * simultaneous calls that have each been running eleven minutes — it still reads zero.
 * The `calls` table has the rows that are burning money right now.
 */
export async function checkSpendGuard(
  deps: SpendGuardDeps,
  businessId: string,
  timeZone: string,
): Promise<Result<SpendGuardVerdict>> {
  return attempt(async () => {
    const now = deps.clock.now()
    const periodStart = periodDayFor(timeZone, now)
    const guard = await deps.spendGuards.find(businessId)

    if (guard === null) {
      // No configured cap. Allow, and report zeroes rather than pretending to know.
      return {
        allowed: true,
        usage: {
          periodStart,
          minutesUsed: 0,
          minuteCap: null,
          costMinorUsed: 0,
          costCapMinor: null,
        },
      }
    }

    const since = wallToInstant(timeZone, periodStart, '00:00')
    const minutesUsed = await deps.calls.sumMinutesSince(businessId, since)
    const costMinorUsed = await deps.calls.sumCostMinorSince(businessId, since)

    const usage: SpendUsage = {
      periodStart,
      minutesUsed,
      minuteCap: guard.dailyMinuteCap,
      costMinorUsed,
      costCapMinor: guard.dailyCostCapMinor,
    }

    // A guard tripped by hand — an owner who has spotted something — stays tripped
    // until they clear it, regardless of what today's numbers say.
    if (guard.isTripped && !shouldAutoReset(guard, now, since)) {
      return { allowed: false, reason: 'manual', usage }
    }

    if (guard.dailyMinuteCap > 0 && minutesUsed >= guard.dailyMinuteCap) {
      return { allowed: false, reason: 'minutes', usage }
    }
    if (guard.dailyCostCapMinor > 0 && costMinorUsed >= guard.dailyCostCapMinor) {
      return { allowed: false, reason: 'cost', usage }
    }

    return { allowed: true, usage }
  })
}

/**
 * An auto-resetting guard un-trips when the day it tripped on is over.
 *
 * "Over" is measured against the start of the current business-local day, which is why
 * `since` is passed in rather than recomputed: a guard tripped yesterday at 23:50 must
 * be clear by 00:01 today, and comparing 24-hour windows would keep it tripped until
 * nearly midnight.
 */
function shouldAutoReset(guard: SpendGuardRow, now: Date, dayStart: Date): boolean {
  if (!guard.autoReset) return false
  if (guard.trippedAt === null) return true
  void now
  return guard.trippedAt.getTime() < dayStart.getTime()
}

/**
 * Records that the guard has tripped, so the dashboard can show it and the owner can be
 * told. Separate from `checkSpendGuard` because the check runs on the answer path and
 * must not turn a read into a write on every single call.
 */
export async function tripSpendGuard(
  deps: Pick<SpendGuardDeps, 'spendGuards' | 'clock'>,
  businessId: string,
): Promise<Result<SpendGuardRow>> {
  return attempt(async () => deps.spendGuards.setTripped(businessId, true, deps.clock.now()))
}

export async function resetSpendGuard(
  deps: Pick<SpendGuardDeps, 'spendGuards'>,
  businessId: string,
): Promise<Result<SpendGuardRow>> {
  return attempt(async () => deps.spendGuards.setTripped(businessId, false, null))
}
