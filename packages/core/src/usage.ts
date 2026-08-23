/**
 * Usage metering — `usage_records` in MASTER-PLAN 4.1, priced from section 10.
 *
 * Two rules run through this file.
 *
 *   1. **The period is a business-local date, not a UTC one.** A call at 00:30 IST is
 *      billed to that day in Kolkata, not to the previous day in London. Every function
 *      here takes the business timezone for that reason and nothing computes a period
 *      from `Date` alone.
 *   2. **Every write is an atomic increment.** Calls end concurrently; a
 *      read-modify-write loses minutes, and lost minutes are lost revenue that nobody
 *      reconciles because nothing looks wrong.
 */

import { InvalidInputError } from './errors'
import type {
  CallRow,
  SubscriptionRepository,
  UsageMetric,
  UsageRepository,
  UsageRow,
} from './ports'
import { attempt, type Result } from './result'
import { localDateOf, type LocalDate } from './time/timezone'
import type { Minor } from './types'

export type UsageDeps = {
  readonly usage: UsageRepository
  readonly subscriptions: SubscriptionRepository
}

/** The metering day a moment belongs to, in the business's own calendar. */
export function periodDayFor(timeZone: string, at: Date): LocalDate {
  return localDateOf(timeZone, at.getTime())
}

/** The metering month, as its first day. `usage_records.period_start` is a date. */
export function periodMonthFor(timeZone: string, at: Date): LocalDate {
  return `${localDateOf(timeZone, at.getTime()).slice(0, 7)}-01`
}

/**
 * Billable minutes for a call.
 *
 * Rounded **up** to the whole minute, which is how every telephony provider in this
 * market bills us and therefore the only rounding that does not quietly lose money on
 * short calls. A 20-second wrong number costs a minute; that is the deal, and section
 * 10 prices it that way.
 */
export function billableMinutes(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec < 0) {
    throw new InvalidInputError('durationSec', 'must be a non-negative number')
  }
  return Math.ceil(durationSec / 60)
}

export interface RecordCallUsageInput {
  readonly timeZone: string
  readonly call: Pick<CallRow, 'durationSec' | 'startedAt' | 'costMinor' | 'tokensIn' | 'tokensOut'>
}

/**
 * Meters one finished call: a call, its minutes, and its tokens.
 *
 * Attributed to the day the call **started**, not the day it ended. A call that begins
 * at 23:58 and runs eight minutes belongs to the day the customer rang, which is also
 * the day the spend guard was checked against.
 */
export async function recordCallUsage(
  deps: Pick<UsageDeps, 'usage'>,
  businessId: string,
  input: RecordCallUsageInput,
): Promise<Result<readonly UsageRow[]>> {
  return attempt(async () => {
    const day = periodDayFor(input.timeZone, input.call.startedAt)
    const minutes = billableMinutes(input.call.durationSec ?? 0)
    const tokens = (input.call.tokensIn ?? 0) + (input.call.tokensOut ?? 0)

    const written: UsageRow[] = [
      await deps.usage.increment(businessId, day, 'calls', 1),
      await deps.usage.increment(businessId, day, 'minutes', minutes),
    ]
    if (tokens > 0) written.push(await deps.usage.increment(businessId, day, 'ai_tokens', tokens))

    return written
  })
}

export async function recordAppointmentBooked(
  deps: Pick<UsageDeps, 'usage'>,
  businessId: string,
  timeZone: string,
  at: Date,
): Promise<Result<UsageRow>> {
  return attempt(async () =>
    deps.usage.increment(businessId, periodDayFor(timeZone, at), 'appointments', 1),
  )
}

/* ------------------------------------------------------------------ totals */

export interface UsageTotals {
  readonly periodStart: LocalDate
  readonly minutes: number
  readonly calls: number
  readonly appointments: number
  readonly aiTokens: number
}

export async function totalsForDay(
  deps: Pick<UsageDeps, 'usage'>,
  businessId: string,
  timeZone: string,
  at: Date,
): Promise<Result<UsageTotals>> {
  return attempt(async () => {
    const periodStart = periodDayFor(timeZone, at)
    const rows = await deps.usage.listForPeriod(businessId, periodStart)
    const by = (metric: UsageMetric): number =>
      rows.find((row) => row.metric === metric)?.value ?? 0

    return {
      periodStart,
      minutes: by('minutes'),
      calls: by('calls'),
      appointments: by('appointments'),
      aiTokens: by('ai_tokens'),
    }
  })
}

/* -------------------------------------------------------------- entitlement */

export interface OverageEstimate {
  readonly includedMinutes: number
  readonly usedMinutes: number
  readonly overageMinutes: number
  readonly overageMinor: Minor
}

/**
 * Minutes used against the plan, and what the excess costs.
 *
 * Integer arithmetic throughout: `minute_overage_minor` is already paise per minute, so
 * the product is paise, and no float ever touches a number that ends up on an invoice
 * (CLAUDE.md rule 8).
 */
export async function estimateOverage(
  deps: UsageDeps,
  businessId: string,
  timeZone: string,
  at: Date,
): Promise<Result<OverageEstimate | null>> {
  return attempt(async () => {
    const subscription = await deps.subscriptions.findActive(businessId)
    if (subscription === null) return null

    // Sum the days of the billing period rather than reading a month row, because the
    // billing period rarely starts on the first of the month.
    let usedMinutes = 0
    for (
      let cursor = new Date(subscription.currentPeriodStart);
      cursor.getTime() <
      Math.min(subscription.currentPeriodEnd.getTime(), at.getTime() + 86_400_000);
      cursor = new Date(cursor.getTime() + 86_400_000)
    ) {
      const row = await deps.usage.find(businessId, periodDayFor(timeZone, cursor), 'minutes')
      usedMinutes += row?.value ?? 0
    }

    const overageMinutes = Math.max(0, Math.ceil(usedMinutes) - subscription.includedMinutes)
    return {
      includedMinutes: subscription.includedMinutes,
      usedMinutes: Math.ceil(usedMinutes),
      overageMinutes,
      overageMinor: overageMinutes * subscription.minuteOverageMinor,
    }
  })
}
