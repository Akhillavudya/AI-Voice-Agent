/**
 * Presentation formatting. Everything a screen renders as text goes through here so
 * that money, phone numbers, dates and durations look the same on every page.
 *
 * Two rules from CLAUDE.md are enforced by the types rather than by discipline:
 * money arrives as integer minor units and there is no overload that takes a float;
 * instants arrive as `Date` and every date formatter demands a timezone, because
 * "6:30 pm" is meaningless until you say whose 6:30 it is.
 */

import { instantToWall, localDateOf, type LocalDate } from '@nova/core'

/* -------------------------------------------------------------------- money */

/**
 * Paise to rupees. `12500` renders as `₹125`, `12550` as `₹125.50` — trailing paise
 * appear only when they are not zero, because a price list of `₹1,200.00` reads like a
 * spreadsheet and Indian price lists do not.
 */
export function money(minor: number, currency = 'INR'): string {
  const major = minor / 100
  const fractionDigits = minor % 100 === 0 ? 0 : 2
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(major)
}

/** For axis labels and tiles, where `₹1,20,000` is too wide: `₹1.2L`. */
export function moneyCompact(minor: number): string {
  const rupees = Math.round(minor / 100)
  if (rupees >= 10_000_000) return `₹${(rupees / 10_000_000).toFixed(1)}Cr`
  if (rupees >= 100_000) return `₹${(rupees / 100_000).toFixed(1)}L`
  if (rupees >= 1_000) return `₹${(rupees / 1_000).toFixed(rupees >= 10_000 ? 0 : 1)}k`
  return `₹${rupees}`
}

export function number(value: number): string {
  return new Intl.NumberFormat('en-IN').format(value)
}

export function percent(value: number, digits = 0): string {
  return `${(value * 100).toFixed(digits)}%`
}

/* ------------------------------------------------------------------- phones */

/**
 * E.164 to something a person can read back over a counter. Indian mobiles get the
 * `+91 98765 43210` grouping; anything else keeps its digits and just gains a space
 * after the country code, because inventing a grouping for a country you do not know
 * is how a number becomes unreadable.
 */
export function phone(e164: string | null | undefined): string {
  if (e164 === null || e164 === undefined || e164.length === 0) return 'Unknown'
  if (e164.startsWith('+91') && e164.length === 13) {
    return `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`
  }
  return e164
}

/** The last four digits, for a list where the full number is noise. */
export function phoneTail(e164: string | null | undefined): string {
  if (e164 === null || e164 === undefined) return '····'
  return `····${e164.slice(-4)}`
}

/* ---------------------------------------------------------------- durations */

/** Seconds to `m:ss`, the shape a call log wants. */
export function clock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—'
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Milliseconds from the start of a call, for transcript gutters. */
export function clockMs(ms: number): string {
  return clock(ms / 1000)
}

/** Minutes to `1h 30m`. Used for service durations and monthly usage. */
export function minutes(value: number): string {
  const whole = Math.round(value)
  if (whole < 60) return `${whole} min`
  const h = Math.floor(whole / 60)
  const m = whole % 60
  return m === 0 ? `${h} hr` : `${h}h ${m}m`
}

export function latency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`
}

/* -------------------------------------------------------------------- dates */

const dateCache = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone}|${JSON.stringify(options)}`
  const hit = dateCache.get(key)
  if (hit !== undefined) return hit
  const made = new Intl.DateTimeFormat('en-IN', { ...options, timeZone })
  dateCache.set(key, made)
  return made
}

/** `6:30 pm` in the business's own timezone. */
export function time(timeZone: string, at: Date): string {
  return formatter(timeZone, { hour: 'numeric', minute: '2-digit', hour12: true })
    .format(at)
    .toLowerCase()
}

/** `Tue 24 Aug`. */
export function day(timeZone: string, at: Date): string {
  return formatter(timeZone, { weekday: 'short', day: 'numeric', month: 'short' }).format(at)
}

/** `Tue 24 Aug 2026`. */
export function dayLong(timeZone: string, at: Date): string {
  return formatter(timeZone, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(at)
}

/** `24 Aug, 6:30 pm` — the default for a list column. */
export function dateTime(timeZone: string, at: Date): string {
  return `${formatter(timeZone, { day: 'numeric', month: 'short' }).format(at)}, ${time(timeZone, at)}`
}

/** `Today`, `Yesterday`, or the date. Lists read faster with the first two. */
export function relativeDay(timeZone: string, at: Date, now = new Date()): string {
  const target = localDateOf(timeZone, at.getTime())
  const today = localDateOf(timeZone, now.getTime())
  if (target === today) return 'Today'
  const yesterday = localDateOf(timeZone, now.getTime() - 86_400_000)
  if (target === yesterday) return 'Yesterday'
  const tomorrow = localDateOf(timeZone, now.getTime() + 86_400_000)
  if (target === tomorrow) return 'Tomorrow'
  return day(timeZone, at)
}

/** `Today, 6:30 pm`. */
export function relativeDateTime(timeZone: string, at: Date, now = new Date()): string {
  return `${relativeDay(timeZone, at, now)}, ${time(timeZone, at)}`
}

/** `4 min ago`, `3 h ago`, `6 d ago`. Past only; a future instant returns "just now". */
export function ago(at: Date, now = new Date()): string {
  const seconds = Math.floor((now.getTime() - at.getTime()) / 1000)
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`
  if (seconds < 2_592_000) return `${Math.floor(seconds / 86_400)} d ago`
  return `${Math.floor(seconds / 2_592_000)} mo ago`
}

/** The `YYYY-MM-DD` a `<input type="date">` round-trips, in the business's timezone. */
export function isoDate(timeZone: string, at: Date): LocalDate {
  return localDateOf(timeZone, at.getTime())
}

/** `18:30`, for a `<input type="time">` prefilled from an instant. */
export function isoTime(timeZone: string, at: Date): string {
  const wall = instantToWall(timeZone, at.getTime())
  return wall.time.slice(0, 5)
}

/** `Aug 2026`. */
export function monthLabel(timeZone: string, at: Date): string {
  return formatter(timeZone, { month: 'short', year: 'numeric' }).format(at)
}

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

/** A `time` column from Postgres arrives as a 1970 `Date`; only the clock is real. */
export function timeOfDay(value: Date): string {
  return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`
}

/** Renders `09:00` as `9:00 am` for display. */
export function spokenTimeOfDay(value: string): string {
  const [h = '0', m = '00'] = value.split(':')
  const hour = Number(h)
  const suffix = hour < 12 ? 'am' : 'pm'
  const twelve = hour % 12 === 0 ? 12 : hour % 12
  return `${twelve}:${m} ${suffix}`
}

/* -------------------------------------------------------------------- text */

export function initials(name: string | null | undefined): string {
  if (name === null || name === undefined || name.trim().length === 0) return '·'
  const parts = name.trim().split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : ''
  return (first + last).toUpperCase()
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

/** `scheduled` → `Scheduled`; `no_show` → `No show`. */
export function humanise(value: string): string {
  const spaced = value.replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
