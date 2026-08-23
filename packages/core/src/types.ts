/**
 * Domain row shapes as `packages/core` wants them, which is deliberately *not* how
 * Prisma returns them.
 *
 * Three differences, each load-bearing:
 *
 *   1. Times of day are `'HH:mm'` strings, not `Date` objects pinned to 1970-01-01.
 *      Prisma maps `@db.Time` to a Date, which invites a reader to do epoch arithmetic
 *      on a value that has no date. A string cannot be added to.
 *   2. Instants are `Date`, always UTC, always a real moment.
 *   3. Rows carry only the columns the algorithm reads. A repository that returns a
 *      whole Prisma model still satisfies these types structurally, but core cannot
 *      accidentally start depending on a column nobody promised it.
 */

import type { LocalDate, LocalTime, Weekday } from './time/timezone'

/** E.164, e.g. `+919876543210`. Normalised at the boundary, never inside core. */
export type E164 = string

/** Integer minor units. Rupees are paise. Never a float (CLAUDE.md rule 8). */
export type Minor = number

export type AppointmentStatus = 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show'

export type AppointmentSource = 'ai_call' | 'dashboard' | 'web' | 'import'

/** Statuses whose time is actually reserved. Matches the generated `active_range`. */
export const ACTIVE_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = ['scheduled', 'confirmed']

export interface ServiceRow {
  readonly id: string
  readonly name: string
  readonly durationMin: number
  readonly bufferBeforeMin: number
  readonly bufferAfterMin: number
  readonly priceMinor: Minor
  readonly currency: string
  readonly isActive: boolean
}

export interface StaffRow {
  readonly id: string
  readonly name: string
  readonly isActive: boolean
}

/**
 * One opening period. A salon with a lunch break is two rows for the same weekday —
 * MASTER-PLAN 4.1 puts `opens_at` in the unique key precisely so a split shift is
 * expressible, and split shifts are the common case in this market.
 */
export interface BusinessHoursRow {
  readonly weekday: Weekday
  readonly opensAt: LocalTime
  readonly closesAt: LocalTime
  readonly isClosed: boolean
}

/**
 * `isClosed: true` closes the day outright. `isClosed: false` with `opensAt`/`closesAt`
 * is a **half day**, and it replaces the weekday's business hours rather than
 * intersecting with them — a Diwali 10:00-14:00 is the whole story for that date, not a
 * further restriction on 09:00-20:00.
 */
export interface HolidayRow {
  readonly date: LocalDate
  readonly name: string
  readonly isClosed: boolean
  readonly opensAt: LocalTime | null
  readonly closesAt: LocalTime | null
}

export interface StaffScheduleRow {
  readonly staffId: string
  readonly weekday: Weekday
  readonly startsAt: LocalTime
  readonly endsAt: LocalTime
}

/** Instants, not wall clock: a holiday abroad is still time off here. */
export interface StaffTimeOffRow {
  readonly staffId: string
  readonly startsAt: Date
  readonly endsAt: Date
}

/**
 * Anything already occupying a staff member's calendar: an active appointment, or a
 * live hold from another caller who is mid-booking right now.
 *
 * The buffers are the *booked service's* buffers, not the candidate's. Carrying them
 * here is what lets the algorithm keep a new appointment's setup time from landing
 * inside the previous appointment's clean-up time. See `availability.ts`.
 */
export interface BusyRow {
  readonly staffId: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly bufferBeforeMin: number
  readonly bufferAfterMin: number
  readonly kind: 'appointment' | 'hold'
}

/**
 * Per-tenant availability policy, straight off `ai_configs` (MASTER-PLAN 4.1). The
 * defaults here are the schema defaults; a caller that omits the config gets them.
 */
export interface AvailabilityPolicy {
  readonly slotGranularityMin: number
  readonly minNoticeMinutes: number
  readonly maxAdvanceDays: number
}

export const DEFAULT_AVAILABILITY_POLICY: AvailabilityPolicy = {
  slotGranularityMin: 15,
  minNoticeMinutes: 60,
  maxAdvanceDays: 60,
}

/** `ai_configs.slot_granularity_min` CHECK. Anything else is a corrupt row. */
export const ALLOWED_SLOT_GRANULARITIES: readonly number[] = [5, 10, 15, 20, 30, 60]

/**
 * Morning ends at noon, afternoon at 17:00, evening runs to close. Boundaries are on
 * the business's wall clock, and a slot belongs to exactly one of them.
 */
export type PartOfDay = 'morning' | 'afternoon' | 'evening'

export const PART_OF_DAY_BOUNDARIES = {
  /** Minutes past local midnight where afternoon begins. */
  afternoonStartsAt: 12 * 60,
  /** Minutes past local midnight where evening begins. */
  eveningStartsAt: 17 * 60,
} as const

export function partOfDayFor(minutesFromMidnight: number): PartOfDay {
  if (minutesFromMidnight < PART_OF_DAY_BOUNDARIES.afternoonStartsAt) return 'morning'
  if (minutesFromMidnight < PART_OF_DAY_BOUNDARIES.eveningStartsAt) return 'afternoon'
  return 'evening'
}
