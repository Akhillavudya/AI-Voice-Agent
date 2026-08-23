/**
 * Wall-clock <-> instant conversion in an IANA timezone.
 *
 * A scheduler has to answer two questions that most date libraries answer ambiguously.
 *
 *   1. What instant is "02:30" on a spring-forward day, when 02:30 never happens?
 *   2. What instant is "01:30" on a fall-back day, when 01:30 happens twice?
 *
 * `date-fns-tz`'s `fromZonedTime` resolves (1) *backwards* — 02:30 on 2026-03-08 in New
 * York comes back as 01:30 EST, an hour before the business meant to open — and
 * resolves (2) to the *second* occurrence, silently dropping the first hour of a window
 * that spans the repeat. Both are defensible for formatting and wrong for availability.
 *
 * This module applies one rule instead — the same one `Temporal`'s `compatible`
 * disambiguation applies, and the one every calendar app anyone has ever used applies:
 *
 *   Gap: push forward by the size of the jump. 02:30 on 2026-03-08 in New York becomes
 *        03:30 EDT, so a window that opens at 02:30 opens half an hour into the day the
 *        clock actually has, never an hour before it.
 *   Ambiguity: take the first occurrence. 01:00 on 2026-11-01 is 01:00 EDT, not 01:00
 *        EST an hour later — which also means a window spanning the repeated hour keeps
 *        both copies of it, and a 25-hour day sells 25 hours of slots.
 *
 * See tests/timezone.test.ts, which asserts both directly.
 *
 * **Deviation from MASTER-PLAN 5.3**, which says "all arithmetic in the business
 * timezone via `date-fns-tz`". The one primitive this file needs from a tz library is
 * "what offset was in force at instant T", and `date-fns-tz`'s `getTimezoneOffset` does
 * not answer that: it reads its `Date` argument as a *wall clock*, so on 2026-11-01 it
 * reports EST for 05:00Z, an instant that was still EDT. Building the whole algorithm
 * on it would put every fall-back-day slot an hour out. `Intl.DateTimeFormat` reads the
 * same IANA database, answers the instant question exactly, ships with the runtime, and
 * is what `date-fns-tz` itself calls underneath.
 */

import { InvalidLocalDateError, InvalidLocalTimeError, InvalidTimeZoneError } from '../errors'

/** `'yyyy-MM-dd'` in a business's local calendar. Never an instant. */
export type LocalDate = string
/** `'HH:mm'`, 24-hour, in a business's local clock. Never an instant. */
export type LocalTime = string

/** Sunday = 0 ... Saturday = 6. Matches `business_hours.weekday` and `Date#getUTCDay`. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export const MS_PER_MINUTE = 60_000
export const MS_PER_HOUR = 3_600_000
export const MS_PER_DAY = 86_400_000
export const MINUTES_PER_DAY = 1_440

const LOCAL_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const LOCAL_TIME_PATTERN = /^(\d{2}):(\d{2})(?::(\d{2}))?$/

/* ------------------------------------------------------------------- parsing */

/**
 * `'09:30'` -> 570 minutes past local midnight. Accepts `'HH:mm'` and `'HH:mm:ss'`.
 *
 * `'24:00'` is admitted as end-of-day: a business that closes at midnight stores
 * `closes_at = '24:00'`, because a `'00:00'` would sort before its own `opens_at` and
 * the `CHECK (closes_at > opens_at)` in the schema would reject the row.
 */
export function parseLocalTime(value: LocalTime): number {
  const matched = LOCAL_TIME_PATTERN.exec(value)
  if (matched === null) throw new InvalidLocalTimeError(value)

  const hours = Number(matched[1])
  const minutes = Number(matched[2])
  const seconds = matched[3] === undefined ? 0 : Number(matched[3])

  const isEndOfDay = hours === 24 && minutes === 0
  if (!isEndOfDay && (hours > 23 || minutes > 59)) throw new InvalidLocalTimeError(value)
  if (seconds !== 0) throw new InvalidLocalTimeError(value)

  return hours * 60 + minutes
}

/** 570 -> `'09:30'`. Minutes past local midnight; may reach 1440 for end-of-day. */
export function formatLocalTime(minutesFromMidnight: number): LocalTime {
  const total = Math.trunc(minutesFromMidnight)
  const hours = Math.floor(total / 60)
  const minutes = total - hours * 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

interface DateParts {
  readonly year: number
  readonly month: number
  readonly day: number
}

function parseLocalDate(value: LocalDate): DateParts {
  const matched = LOCAL_DATE_PATTERN.exec(value)
  if (matched === null) throw new InvalidLocalDateError(value)

  const year = Number(matched[1])
  const month = Number(matched[2])
  const day = Number(matched[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new InvalidLocalDateError(value)

  // Round-trip through UTC to reject 2026-02-30 and friends, which would otherwise roll
  // silently into March and put a slot on a day the caller never asked about.
  const rolled = new Date(Date.UTC(year, month - 1, day))
  if (rolled.getUTCFullYear() !== year) throw new InvalidLocalDateError(value)
  if (rolled.getUTCMonth() !== month - 1) throw new InvalidLocalDateError(value)
  if (rolled.getUTCDate() !== day) throw new InvalidLocalDateError(value)

  return { year, month, day }
}

function formatDateParts(year: number, month: number, day: number): LocalDate {
  const y = String(year).padStart(4, '0')
  const m = String(month).padStart(2, '0')
  const d = String(day).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/* ------------------------------------------------------------------ tz offset */

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone)
  if (cached !== undefined) return cached

  let formatter: Intl.DateTimeFormat
  try {
    // `en-US` with an explicit `hourCycle` so the parts are ASCII digits in a known
    // order regardless of the host locale. The locale never reaches a user; only the
    // numbers are read.
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    throw new InvalidTimeZoneError(timeZone)
  }

  formatterCache.set(timeZone, formatter)
  return formatter
}

/**
 * Offset in milliseconds (local minus UTC) that `timeZone` was on at `instantMs`.
 *
 * Computed by asking `Intl` what the local clock read at that instant and subtracting.
 * Exact by construction, and the only place in this package that touches the tz
 * database.
 *
 * Memoised on the hour, because the availability scan asks about the same handful of
 * instants thousands of times and `formatToParts` is the one genuinely slow call in
 * here. Offsets only ever change on a tz-database boundary and no jurisdiction has ever
 * put one off a whole hour, so bucketing by the hour is exact rather than approximate.
 */
const offsetCache = new Map<string, number>()

export function offsetAt(timeZone: string, instantMs: number): number {
  const bucket = Math.floor(instantMs / MS_PER_HOUR)
  const key = `${timeZone}|${bucket}`

  const cached = offsetCache.get(key)
  if (cached !== undefined) return cached

  const at = bucket * MS_PER_HOUR
  const parts = formatterFor(timeZone).formatToParts(new Date(at))

  let year = 0
  let month = 1
  let day = 1
  let hour = 0
  let minute = 0
  let second = 0

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value)
        break
      case 'month':
        month = Number(part.value)
        break
      case 'day':
        day = Number(part.value)
        break
      case 'hour':
        // Some ICU builds still render midnight as "24" under h23.
        hour = Number(part.value) % 24
        break
      case 'minute':
        minute = Number(part.value)
        break
      case 'second':
        second = Number(part.value)
        break
      default:
        break
    }
  }

  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute, second)
  const offset = asIfUtc - at

  // Unbounded growth would be a leak in a process that runs for weeks. 8192 hourly
  // buckets is roughly a year of one timezone; past that, start clean rather than evict
  // one at a time, which is measurably slower and no more correct.
  if (offsetCache.size > 8192) offsetCache.clear()
  offsetCache.set(key, offset)
  return offset
}

/** Throws unless `timeZone` is a zone this runtime's tz database knows. */
export function assertTimeZone(timeZone: string): void {
  formatterFor(timeZone)
}

/* -------------------------------------------------------- wall clock -> instant */

/**
 * The wall-clock reading expressed as the epoch of the same numbers read as UTC:
 * `2026-03-08 02:30` local becomes `2026-03-08T02:30:00Z`. This is a *label*, not an
 * instant; it exists only as the input to `resolveWall`.
 */
function wallLabel(parts: DateParts, minutesFromMidnight: number): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day) + minutesFromMidnight * MS_PER_MINUTE
}

function resolveWall(timeZone: string, label: number): number {
  // Two passes: guess the offset at the label, correct once using the offset at the
  // guessed instant. No real zone shifts by more than a couple of hours, so the second
  // pass always lands on the correct side of a transition.
  const firstOffset = offsetAt(timeZone, label)
  const first = label - firstOffset
  const secondOffset = offsetAt(timeZone, first)
  const second = label - secondOffset

  // Both passes agreed on the offset, so `first` reproduces the label by construction:
  // an unambiguous wall clock, or the first of two occurrences of an ambiguous one.
  if (first === second) return first

  const firstValid = first + offsetAt(timeZone, first) === label
  const secondValid = second + offsetAt(timeZone, second) === label

  if (firstValid && secondValid) return Math.min(first, second) // ambiguous -> earlier
  if (firstValid) return first
  if (secondValid) return second

  // Neither reproduces the label: this wall clock never happened. The later candidate
  // is the far side of the gap — the instant the clock jumped to.
  return Math.max(first, second)
}

/**
 * The earliest instant whose local time in `timeZone` is at or after the given wall
 * clock. See the file header for the gap/ambiguity policy.
 */
export function wallToInstantMs(
  timeZone: string,
  date: LocalDate,
  minutesFromMidnight: number,
): number {
  return resolveWall(timeZone, wallLabel(parseLocalDate(date), minutesFromMidnight))
}

/** `wallToInstantMs`, taking `'HH:mm'` and returning a `Date`. */
export function wallToInstant(timeZone: string, date: LocalDate, time: LocalTime): Date {
  return new Date(wallToInstantMs(timeZone, date, parseLocalTime(time)))
}

/* -------------------------------------------------------- instant -> wall clock */

export interface WallClock {
  readonly date: LocalDate
  readonly time: LocalTime
  readonly weekday: Weekday
  readonly minutesFromMidnight: number
  /** Offset (local minus UTC) in milliseconds at this instant. */
  readonly offsetMs: number
}

/** Reads an instant as a wall clock in `timeZone`. Exact, including across DST. */
export function instantToWall(timeZone: string, instantMs: number): WallClock {
  const offsetMs = offsetAt(timeZone, instantMs)
  const shifted = new Date(instantMs + offsetMs)
  const minutesFromMidnight = shifted.getUTCHours() * 60 + shifted.getUTCMinutes()

  return {
    date: formatDateParts(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth() + 1,
      shifted.getUTCDate(),
    ),
    time: formatLocalTime(minutesFromMidnight),
    weekday: shifted.getUTCDay() as Weekday,
    minutesFromMidnight,
    offsetMs,
  }
}

/** The local calendar date an instant falls on in `timeZone`. */
export function localDateOf(timeZone: string, instantMs: number): LocalDate {
  return instantToWall(timeZone, instantMs).date
}

/* ------------------------------------------------------------ calendar walking */

/**
 * Local dates from `start` to `end` inclusive.
 *
 * Walks the *calendar*, never epoch milliseconds, so it is immune to DST: a 23-hour day
 * and a 25-hour day both advance the date by exactly one. This is also what makes month
 * and year boundaries fall out for free rather than needing a special case.
 */
export function eachLocalDate(start: LocalDate, end: LocalDate): LocalDate[] {
  const from = parseLocalDate(start)
  const to = parseLocalDate(end)

  const dates: LocalDate[] = []
  let cursor = Date.UTC(from.year, from.month - 1, from.day)
  const last = Date.UTC(to.year, to.month - 1, to.day)

  while (cursor <= last) {
    const at = new Date(cursor)
    dates.push(formatDateParts(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate()))
    cursor += MS_PER_DAY
  }
  return dates
}

/** `addLocalDays('2026-12-31', 1)` -> `'2027-01-01'`. Calendar arithmetic, not epoch. */
export function addLocalDays(date: LocalDate, days: number): LocalDate {
  const parts = parseLocalDate(date)
  const at = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + days * MS_PER_DAY)
  return formatDateParts(at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate())
}

/** Whole local days from `from` to `to`; negative when `to` precedes `from`. */
export function localDaysBetween(from: LocalDate, to: LocalDate): number {
  const a = parseLocalDate(from)
  const b = parseLocalDate(to)
  const deltaMs = Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)
  return Math.round(deltaMs / MS_PER_DAY)
}

/** The weekday of a local date, without constructing an instant. */
export function weekdayOf(date: LocalDate): Weekday {
  const parts = parseLocalDate(date)
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay() as Weekday
}

/** Tests and diagnostics only: drops the memoised offsets. */
export function clearOffsetCache(): void {
  offsetCache.clear()
}
