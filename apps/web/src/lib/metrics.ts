/**
 * The numbers the overview and analytics pages show, computed once and in one place.
 *
 * Everything here takes `businessId` first (CLAUDE.md #2) and runs inside `withTenant`,
 * so RLS is underneath every query even though the caller has already been checked.
 *
 * Dates: a "day" is a day in the business's own timezone, not in UTC and not in the
 * viewer's. A gym in Guwahati closing at 10pm and a report that rolls over at 5:30am
 * because the server is in UTC is the kind of bug that makes an owner stop trusting
 * the dashboard, so the range is always converted through `wallToInstant`.
 */

import { addLocalDays, eachLocalDate, localDateOf, wallToInstant, type LocalDate } from '@nova/core'
import { withTenant } from '@nova/db'

export type Grain = 'day' | 'week' | 'month'

export interface Range {
  readonly from: LocalDate
  readonly to: LocalDate
  readonly start: Date
  readonly end: Date
}

/** A local-date range in the business's timezone, half-open: [start, end). */
export function rangeOf(timeZone: string, from: LocalDate, to: LocalDate): Range {
  return {
    from,
    to,
    start: wallToInstant(timeZone, from, '00:00'),
    end: wallToInstant(timeZone, addLocalDays(to, 1), '00:00'),
  }
}

/** The last `days` days, ending today, in the business's timezone. */
export function lastDays(timeZone: string, days: number, now = new Date()): Range {
  const today = localDateOf(timeZone, now.getTime())
  return rangeOf(timeZone, addLocalDays(today, -(days - 1)), today)
}

export interface Kpis {
  readonly calls: number
  readonly answered: number
  readonly minutes: number
  readonly bookings: number
  readonly leads: number
  readonly transferred: number
  readonly resolvedByAi: number
  readonly avgDurationSec: number
  readonly costMinor: number
  readonly bookedValueMinor: number
  readonly newCallers: number
}

const EMPTY_KPIS: Kpis = {
  calls: 0,
  answered: 0,
  minutes: 0,
  bookings: 0,
  leads: 0,
  transferred: 0,
  resolvedByAi: 0,
  avgDurationSec: 0,
  costMinor: 0,
  bookedValueMinor: 0,
  newCallers: 0,
}

/**
 * The headline numbers for a range.
 *
 * `bookedValueMinor` is the list price of what the AI booked, not revenue collected —
 * a booking is not money until someone turns up. The label on the tile says so.
 */
export async function kpis(businessId: string, range: Range): Promise<Kpis> {
  return withTenant(businessId, async (tx) => {
    const window = { gte: range.start, lt: range.end }

    const [calls, appointments, leads, distinctCallers] = await Promise.all([
      tx.call.findMany({
        where: { startedAt: window },
        select: {
          durationSec: true,
          answeredAt: true,
          transferred: true,
          resolvedByAi: true,
          costMinor: true,
        },
      }),
      tx.appointment.findMany({
        where: { createdAt: window, source: 'ai_call' },
        select: { service: { select: { priceMinor: true } } },
      }),
      tx.lead.count({ where: { createdAt: window, erasedAt: null } }),
      tx.customer.count({ where: { createdAt: window, erasedAt: null } }),
    ])

    if (calls.length === 0 && appointments.length === 0 && leads === 0) {
      return { ...EMPTY_KPIS, leads, newCallers: distinctCallers }
    }

    const answered = calls.filter((call) => call.answeredAt !== null)
    const totalSeconds = calls.reduce((sum, call) => sum + (call.durationSec ?? 0), 0)

    return {
      calls: calls.length,
      answered: answered.length,
      // Billed the way the plan bills: minutes, rounded up per call, never per day.
      minutes: calls.reduce((sum, call) => sum + Math.ceil((call.durationSec ?? 0) / 60), 0),
      bookings: appointments.length,
      leads,
      transferred: calls.filter((call) => call.transferred).length,
      resolvedByAi: calls.filter((call) => call.resolvedByAi).length,
      avgDurationSec: answered.length === 0 ? 0 : Math.round(totalSeconds / answered.length),
      costMinor: calls.reduce((sum, call) => sum + call.costMinor, 0),
      bookedValueMinor: appointments.reduce((sum, a) => sum + a.service.priceMinor, 0),
      newCallers: distinctCallers,
    }
  })
}

export interface Bucket {
  readonly label: string
  readonly key: string
  readonly calls: number
  readonly bookings: number
  readonly leads: number
  readonly minutes: number
}

/**
 * Calls, bookings and leads bucketed by day, ISO week or month.
 *
 * Bucketing happens in application code rather than in SQL `date_trunc` on purpose:
 * `date_trunc` truncates in the *database's* timezone, and getting the right answer
 * would mean an `AT TIME ZONE` on every query. One pass over a few thousand rows in
 * the business's own timezone is cheaper than getting that wrong.
 */
export async function series(
  businessId: string,
  timeZone: string,
  range: Range,
  grain: Grain,
): Promise<Bucket[]> {
  const [calls, appointments, leads] = await withTenant(businessId, async (tx) =>
    Promise.all([
      tx.call.findMany({
        where: { startedAt: { gte: range.start, lt: range.end } },
        select: { startedAt: true, durationSec: true },
      }),
      tx.appointment.findMany({
        where: { createdAt: { gte: range.start, lt: range.end }, source: 'ai_call' },
        select: { createdAt: true },
      }),
      tx.lead.findMany({
        where: { createdAt: { gte: range.start, lt: range.end }, erasedAt: null },
        select: { createdAt: true },
      }),
    ]),
  )

  const buckets = new Map<string, Bucket>()
  const ensure = (key: string, label: string): Bucket => {
    const existing = buckets.get(key)
    if (existing !== undefined) return existing
    const made: Bucket = { key, label, calls: 0, bookings: 0, leads: 0, minutes: 0 }
    buckets.set(key, made)
    return made
  }

  // Seed every bucket in the range so a quiet Tuesday is a zero, not a gap.
  for (const date of eachLocalDate(range.from, range.to)) {
    const { key, label } = bucketOf(date, grain)
    ensure(key, label)
  }

  const add = (at: Date, patch: (bucket: Bucket) => Bucket): void => {
    const date = localDateOf(timeZone, at.getTime())
    const { key, label } = bucketOf(date, grain)
    buckets.set(key, patch(ensure(key, label)))
  }

  for (const call of calls) {
    add(call.startedAt, (b) => ({
      ...b,
      calls: b.calls + 1,
      minutes: b.minutes + Math.ceil((call.durationSec ?? 0) / 60),
    }))
  }
  for (const appointment of appointments) {
    add(appointment.createdAt, (b) => ({ ...b, bookings: b.bookings + 1 }))
  }
  for (const lead of leads) {
    add(lead.createdAt, (b) => ({ ...b, leads: b.leads + 1 }))
  }

  return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key))
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const

function bucketOf(date: LocalDate, grain: Grain): { key: string; label: string } {
  const [y = '1970', m = '01', d = '01'] = date.split('-')
  if (grain === 'month') {
    return { key: `${y}-${m}`, label: `${MONTH_NAMES[Number(m) - 1] ?? m} ${y.slice(2)}` }
  }
  if (grain === 'week') {
    // Monday-anchored. Weeks that start on Sunday are a US convention; Indian
    // businesses read a week as Monday to Sunday.
    const utc = Date.UTC(Number(y), Number(m) - 1, Number(d))
    const weekday = (new Date(utc).getUTCDay() + 6) % 7
    const monday = new Date(utc - weekday * 86_400_000)
    const key = monday.toISOString().slice(0, 10)
    return { key, label: `${monday.getUTCDate()} ${MONTH_NAMES[monday.getUTCMonth()] ?? ''}` }
  }
  return { key: date, label: `${Number(d)} ${MONTH_NAMES[Number(m) - 1] ?? ''}` }
}

/** Calls per local hour of day. 24 numbers, index = hour. */
export async function hourHistogram(
  businessId: string,
  timeZone: string,
  range: Range,
): Promise<number[]> {
  const calls = await withTenant(businessId, async (tx) =>
    tx.call.findMany({
      where: { startedAt: { gte: range.start, lt: range.end } },
      select: { startedAt: true },
    }),
  )

  const hours = new Array<number>(24).fill(0)
  const hourFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hour12: false,
  })
  for (const call of calls) {
    const hour = Number(hourFormat.format(call.startedAt))
    if (Number.isFinite(hour) && hour >= 0 && hour < 24) hours[hour] = (hours[hour] ?? 0) + 1
  }
  return hours
}

export interface Ranked {
  readonly label: string
  readonly value: number
}

/** Which services the AI actually books, and which intents it hears. */
export async function breakdowns(
  businessId: string,
  range: Range,
): Promise<{ services: Ranked[]; intents: Ranked[]; outcomes: Ranked[] }> {
  return withTenant(businessId, async (tx) => {
    const window = { gte: range.start, lt: range.end }

    const [appointments, calls] = await Promise.all([
      tx.appointment.findMany({
        where: { createdAt: window, source: 'ai_call' },
        select: { service: { select: { name: true } } },
      }),
      tx.call.findMany({
        where: { startedAt: window },
        select: { primaryIntent: true, transferred: true, resolvedByAi: true, answeredAt: true },
      }),
    ])

    const tally = (values: readonly string[]): Ranked[] => {
      const counts = new Map<string, number>()
      for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
      return [...counts.entries()]
        .map(([label, value]) => ({ label, value }))
        .sort((a, b) => b.value - a.value)
    }

    const outcomes: Ranked[] = [
      { label: 'Handled by Nova', value: calls.filter((c) => c.resolvedByAi).length },
      { label: 'Transferred', value: calls.filter((c) => c.transferred).length },
      {
        label: 'Not answered',
        value: calls.filter((c) => c.answeredAt === null).length,
      },
      {
        label: 'Ended early',
        value: calls.filter((c) => c.answeredAt !== null && !c.resolvedByAi && !c.transferred)
          .length,
      },
    ].filter((slice) => slice.value > 0)

    return {
      services: tally(appointments.map((a) => a.service.name)).slice(0, 6),
      intents: tally(
        calls.map((call) => call.primaryIntent).filter((intent): intent is string => intent !== null),
      ).slice(0, 6),
      outcomes,
    }
  })
}

/**
 * Turn latency across a range: the caller stopping to the first word back. P50 and P95
 * because a mean hides the calls that felt slow.
 */
export async function latencyPercentiles(
  businessId: string,
  range: Range,
): Promise<{ p50: number | null; p95: number | null; samples: number }> {
  const rows = await withTenant(businessId, async (tx) =>
    tx.transcriptSegment.findMany({
      where: {
        turnLatencyMs: { not: null },
        call: { startedAt: { gte: range.start, lt: range.end } },
      },
      select: { turnLatencyMs: true },
    }),
  )

  const values = rows
    .map((row) => row.turnLatencyMs)
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b)

  if (values.length === 0) return { p50: null, p95: null, samples: 0 }
  const at = (fraction: number): number =>
    values[Math.min(values.length - 1, Math.floor(values.length * fraction))] ?? 0

  return { p50: at(0.5), p95: at(0.95), samples: values.length }
}

/** A percentage change, or null when there is nothing to compare against. */
export function delta(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null
  return (current - previous) / previous
}
