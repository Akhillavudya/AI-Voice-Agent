/**
 * Fixture builders for the availability suite.
 *
 * The point of these is that a test should read as a sentence about a salon, not as a
 * wall of object literals. `scenario({ hours: weekdays('09:00', '17:00') })` says what
 * it means; the same thing spelled out inline does not, and a test nobody can read is a
 * test nobody will maintain when the algorithm changes.
 *
 * Everything defaults to one salon in Kolkata: open 09:00-17:00 Monday to Saturday, one
 * stylist working the same hours, a 60-minute service with no buffers, 15-minute slot
 * granularity, 60 minutes' notice, and "now" at 08:00 on Monday 15 June 2026. Each test
 * overrides only the thing it is actually about.
 */

import type {
  AvailabilityInput,
  AvailabilityPreference,
  AvailabilityRange,
} from '../src/availability'
import { wallToInstant, type LocalDate, type LocalTime, type Weekday } from '../src/time/timezone'
import type {
  AvailabilityPolicy,
  BusinessHoursRow,
  BusyRow,
  HolidayRow,
  ServiceRow,
  StaffRow,
  StaffScheduleRow,
  StaffTimeOffRow,
} from '../src/types'

export const IST = 'Asia/Kolkata'
export const NY = 'America/New_York'

/** Monday. Every default in this file hangs off it. */
export const MONDAY: LocalDate = '2026-06-15'

export const SUNDAY = 0
export const MONDAY_WD = 1
export const TUESDAY_WD = 2
export const WEDNESDAY_WD = 3
export const THURSDAY_WD = 4
export const FRIDAY_WD = 5
export const SATURDAY_WD = 6

/** `at(IST, '2026-06-15', '09:00')` — a wall clock in a zone, as an instant. */
export function at(timeZone: string, date: LocalDate, time: LocalTime): Date {
  return wallToInstant(timeZone, date, time)
}

/** The same thing for the default salon, which is the 90% case. */
export function ist(date: LocalDate, time: LocalTime): Date {
  return wallToInstant(IST, date, time)
}

/* --------------------------------------------------------------- schedules */

export function hoursOn(
  weekdays: readonly number[],
  opensAt: LocalTime,
  closesAt: LocalTime,
): BusinessHoursRow[] {
  return weekdays.map((weekday) => ({
    weekday: weekday as Weekday,
    opensAt,
    closesAt,
    isClosed: false,
  }))
}

/** Monday to Saturday. Sunday is absent, which is how "closed" is expressed. */
export function weekdayHours(opensAt: LocalTime, closesAt: LocalTime): BusinessHoursRow[] {
  return hoursOn([1, 2, 3, 4, 5, 6], opensAt, closesAt)
}

export function everyDayHours(opensAt: LocalTime, closesAt: LocalTime): BusinessHoursRow[] {
  return hoursOn([0, 1, 2, 3, 4, 5, 6], opensAt, closesAt)
}

export function scheduleOn(
  staffId: string,
  weekdays: readonly number[],
  startsAt: LocalTime,
  endsAt: LocalTime,
): StaffScheduleRow[] {
  return weekdays.map((weekday) => ({
    staffId,
    weekday: weekday as Weekday,
    startsAt,
    endsAt,
  }))
}

export function weekdaySchedule(
  staffId: string,
  startsAt: LocalTime,
  endsAt: LocalTime,
): StaffScheduleRow[] {
  return scheduleOn(staffId, [0, 1, 2, 3, 4, 5, 6], startsAt, endsAt)
}

/* ------------------------------------------------------------------- rows */

export function service(overrides: Partial<ServiceRow> = {}): ServiceRow {
  return {
    id: 'svc-haircut',
    name: 'Haircut',
    durationMin: 60,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    priceMinor: 80_000,
    currency: 'INR',
    isActive: true,
    ...overrides,
  }
}

export function staff(id: string, name = id, isActive = true): StaffRow {
  return { id, name, isActive }
}

export function holiday(overrides: Partial<HolidayRow> & { date: LocalDate }): HolidayRow {
  return {
    name: 'Holiday',
    isClosed: true,
    opensAt: null,
    closesAt: null,
    ...overrides,
  }
}

/** A closed appointment-shaped block on someone's calendar. */
export function booked(
  staffId: string,
  date: LocalDate,
  from: LocalTime,
  to: LocalTime,
  buffers: { before?: number; after?: number } = {},
  timeZone = IST,
): BusyRow {
  return {
    staffId,
    startsAt: at(timeZone, date, from),
    endsAt: at(timeZone, date, to),
    bufferBeforeMin: buffers.before ?? 0,
    bufferAfterMin: buffers.after ?? 0,
    kind: 'appointment',
  }
}

/** A live hold from another caller who is mid-booking right now. */
export function held(
  staffId: string,
  date: LocalDate,
  from: LocalTime,
  to: LocalTime,
  buffers: { before?: number; after?: number } = {},
  timeZone = IST,
): BusyRow {
  return { ...booked(staffId, date, from, to, buffers, timeZone), kind: 'hold' }
}

export function timeOff(staffId: string, startsAt: Date, endsAt: Date): StaffTimeOffRow {
  return { staffId, startsAt, endsAt }
}

/* ------------------------------------------------------------- the scenario */

export interface ScenarioOverrides {
  timeZone?: string
  now?: Date
  service?: ServiceRow
  staff?: readonly StaffRow[]
  range?: AvailabilityRange
  /** Shorthand for a single-day range. */
  on?: LocalDate
  businessHours?: readonly BusinessHoursRow[]
  holidays?: readonly HolidayRow[]
  staffSchedules?: readonly StaffScheduleRow[]
  timeOff?: readonly StaffTimeOffRow[]
  busy?: readonly BusyRow[]
  policy?: AvailabilityPolicy
  preference?: AvailabilityPreference
  limit?: number
}

export function scenario(overrides: ScenarioOverrides = {}): AvailabilityInput {
  const timeZone = overrides.timeZone ?? IST
  const day = overrides.on ?? MONDAY
  const range = overrides.range ?? { from: day, to: day }

  return {
    timeZone,
    // 08:00 local, an hour before opening, so the default 60-minute min-notice does not
    // silently eat the first slot of the day in every test that is not about notice.
    now: overrides.now ?? at(timeZone, MONDAY, '08:00'),
    service: overrides.service ?? service(),
    staff: overrides.staff ?? [staff('stylist-a', 'Asha')],
    range,
    businessHours: overrides.businessHours ?? weekdayHours('09:00', '17:00'),
    holidays: overrides.holidays ?? [],
    staffSchedules: overrides.staffSchedules ?? weekdaySchedule('stylist-a', '09:00', '17:00'),
    timeOff: overrides.timeOff ?? [],
    busy: overrides.busy ?? [],
    policy: overrides.policy,
    preference: overrides.preference,
    // Tests assert on the *whole* set of free times far more often than on the top 3,
    // so the fixture opens the limit up and the top-3 rule gets its own tests.
    limit: overrides.limit ?? 500,
  }
}

/* -------------------------------------------------------------- assertions */

/** `['09:00', '09:15', ...]` — what the caller would actually be offered. */
export function times(slots: readonly { localTime: LocalTime }[]): LocalTime[] {
  return slots.map((slot) => slot.localTime)
}

/** `['2026-06-15 09:00', ...]` for multi-day assertions. */
export function stamps(slots: readonly { localDate: LocalDate; localTime: LocalTime }[]): string[] {
  return slots.map((slot) => `${slot.localDate} ${slot.localTime}`)
}

export function isoTimes(slots: readonly { startsAt: Date }[]): string[] {
  return slots.map((slot) => slot.startsAt.toISOString())
}
