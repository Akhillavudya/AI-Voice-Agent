/**
 * Everything the agent will say out loud, rendered once, here.
 *
 * The tools return `spoken_time`, `spoken_duration` and `price.formatted` because the
 * alternative is the model formatting them, and a model that formats is a model that
 * rounds: "about twelve hundred" for ₹1,200, "around three" for 15:20. Rendering
 * server-side is the difference between a receptionist and a plausible-sounding one.
 *
 * All of it is in the business timezone (`businesses.timezone`), never the server's.
 */

import { instantToWall, type Minor } from '@nova/core'

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

export type WeekdayName = (typeof WEEKDAYS)[number]

/* ------------------------------------------------------------------ instants */

/**
 * ISO 8601 with the business's offset, e.g. `2026-08-24T15:30:00+05:30`.
 *
 * Built from the wall clock rather than `toISOString()` so the string the model sees is
 * the time the caller would read off a clock on the wall. A `Z`-suffixed UTC timestamp
 * is the same instant and a different conversation.
 */
export function isoWithOffset(timeZone: string, at: Date): string {
  const wall = instantToWall(timeZone, at.getTime())
  const shifted = new Date(at.getTime() + wall.offsetMs)
  const seconds = String(shifted.getUTCSeconds()).padStart(2, '0')
  return `${wall.date}T${wall.time}:${seconds}${offsetSuffix(wall.offsetMs)}`
}

function offsetSuffix(offsetMs: number): string {
  if (offsetMs === 0) return 'Z'
  const sign = offsetMs > 0 ? '+' : '-'
  const total = Math.abs(Math.round(offsetMs / 60_000))
  const hours = String(Math.floor(total / 60)).padStart(2, '0')
  const minutes = String(total % 60).padStart(2, '0')
  return `${sign}${hours}:${minutes}`
}

export function weekdayNameOf(timeZone: string, at: Date): WeekdayName {
  return WEEKDAYS[instantToWall(timeZone, at.getTime()).weekday] as WeekdayName
}

/** Weekday name for a `yyyy-MM-dd` calendar date. No zone needed: a date has none. */
export function weekdayNameOfDate(date: string): WeekdayName {
  const index = new Date(`${date}T00:00:00Z`).getUTCDay()
  return WEEKDAYS[index] as WeekdayName
}

/* -------------------------------------------------------------------- times */

/** `15:30` -> `3:30 in the afternoon`. `09:00` -> `9 in the morning`. */
export function spokenClock(localTime: string): string {
  const [rawHour = '0', rawMinute = '00'] = localTime.split(':')
  const hour = Number(rawHour)
  const minute = Number(rawMinute)
  const hour12 = hour % 12 === 0 ? 12 : hour % 12
  const body = minute === 0 ? `${hour12}` : `${hour12}:${String(minute).padStart(2, '0')}`
  return `${body} ${partOfDayPhrase(hour)}`
}

function partOfDayPhrase(hour: number): string {
  if (hour < 12) return 'in the morning'
  if (hour < 17) return 'in the afternoon'
  return 'in the evening'
}

/** Short form for opening windows: `9 AM to 1 PM`. */
export function spokenWindow(opensAt: string, closesAt: string): string {
  return `${clock12(opensAt)} to ${clock12(closesAt)}`
}

function clock12(localTime: string): string {
  const [rawHour = '0', rawMinute = '00'] = localTime.split(':')
  const hour = Number(rawHour)
  const minute = Number(rawMinute)
  const suffix = hour < 12 ? 'AM' : 'PM'
  const hour12 = hour % 12 === 0 ? 12 : hour % 12
  return minute === 0
    ? `${hour12} ${suffix}`
    : `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`
}

/**
 * The full spoken form of an instant: `Tuesday the 24th at 3:30 in the afternoon`.
 *
 * `today`/`tomorrow` replace the weekday when they apply, because that is what a person
 * says and because it removes the caller's most common source of confusion.
 */
export function spokenDateTime(timeZone: string, at: Date, now?: Date): string {
  const wall = instantToWall(timeZone, at.getTime())
  const [, month = '01', day = '01'] = wall.date.split('-')
  const dayLabel = relativeDay(timeZone, wall.date, now) ?? `${WEEKDAYS[wall.weekday]} the ${ordinal(Number(day))}`
  const monthLabel = MONTHS[Number(month) - 1] ?? ''
  const withMonth = relativeDay(timeZone, wall.date, now) === null ? ` of ${monthLabel}` : ''
  return `${dayLabel}${withMonth} at ${spokenClock(wall.time)}`
}

function relativeDay(timeZone: string, date: string, now?: Date): string | null {
  if (now === undefined) return null
  const today = instantToWall(timeZone, now.getTime()).date
  if (date === today) return 'today'
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10)
  return date === tomorrow ? 'tomorrow' : null
}

function ordinal(day: number): string {
  const remainderTen = day % 10
  const remainderHundred = day % 100
  if (remainderTen === 1 && remainderHundred !== 11) return `${day}st`
  if (remainderTen === 2 && remainderHundred !== 12) return `${day}nd`
  if (remainderTen === 3 && remainderHundred !== 13) return `${day}rd`
  return `${day}th`
}

/* ---------------------------------------------------------------- durations */

/** `45` -> `about 45 minutes`. `90` -> `about an hour and a half`. */
export function spokenDuration(minutes: number): string {
  if (minutes < 60) return `about ${minutes} minutes`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  const hourWord = hours === 1 ? 'an hour' : `${hours} hours`
  if (rest === 0) return `about ${hourWord}`
  if (rest === 30) return `about ${hours === 1 ? 'an hour and a half' : `${hours} and a half hours`}`
  return `about ${hourWord} and ${rest} minutes`
}

/* -------------------------------------------------------------------- money */

/**
 * Minor units to a speakable amount: `120000` INR -> `₹1,200`.
 *
 * Integer arithmetic only until the final division, and the division is by a constant
 * power of ten — the value never becomes a float that can drift (CLAUDE.md #8).
 */
export function formatMoney(amountMinor: Minor, currency: string, locale = 'en-IN'): string {
  const major = amountMinor / 100
  const hasPaise = amountMinor % 100 !== 0
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: hasPaise ? 2 : 0,
      maximumFractionDigits: hasPaise ? 2 : 0,
    }).format(major)
  } catch {
    // An unknown currency code is a bad row, not a reason to fail a phone call.
    return `${currency} ${major.toFixed(hasPaise ? 2 : 0)}`
  }
}

export function money(amountMinor: Minor, currency: string, locale?: string) {
  return {
    amount_minor: amountMinor,
    currency,
    formatted: formatMoney(amountMinor, currency, locale),
  }
}
