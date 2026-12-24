/**
 * Opening hours with holidays resolved — shared by `get_hours` and `get_business_info`.
 *
 * It lives here rather than in either handler because "are you open right now" and "what
 * are your hours on Saturday" are the same computation asked at different resolutions,
 * and two implementations of it would eventually disagree in front of a caller.
 *
 * Two rules from MASTER-PLAN 4.1 that a naive version gets wrong:
 *   - A weekday can have several windows. A gym that shuts for lunch is two rows, and
 *     the agent must be able to say "7 to 12 and 4 to 9".
 *   - A holiday with `isClosed: false` is a **half day** and *replaces* the weekday's
 *     hours rather than intersecting with them. Diwali 10:00-14:00 is the whole story
 *     for that date.
 */

import {
  eachLocalDate,
  wallToInstant,
  weekdayOf,
  type BusinessHoursRow,
  type HolidayRow,
  type LocalDate,
} from '@nova/core'

export interface OpeningWindow {
  readonly opensAt: Date
  readonly closesAt: Date
  readonly opensAtLocal: string
  readonly closesAtLocal: string
}

export interface OpeningDay {
  readonly date: LocalDate
  readonly isClosed: boolean
  readonly closedReason: string | null
  readonly windows: readonly OpeningWindow[]
}

export function resolveOpeningDays(input: {
  readonly timeZone: string
  readonly from: LocalDate
  readonly to: LocalDate
  readonly businessHours: readonly BusinessHoursRow[]
  readonly holidays: readonly HolidayRow[]
}): OpeningDay[] {
  const { timeZone, businessHours, holidays } = input
  const holidayByDate = new Map(holidays.map((holiday) => [holiday.date, holiday] as const))

  return eachLocalDate(input.from, input.to).map((date): OpeningDay => {
    const holiday = holidayByDate.get(date)

    if (holiday !== undefined) {
      if (holiday.isClosed) {
        return { date, isClosed: true, closedReason: holiday.name, windows: [] }
      }
      if (holiday.opensAt !== null && holiday.closesAt !== null) {
        return {
          date,
          isClosed: false,
          closedReason: holiday.name,
          windows: [windowOf(timeZone, date, holiday.opensAt, holiday.closesAt)],
        }
      }
    }

    const weekday = weekdayOf(date)
    const windows = businessHours
      .filter((row) => row.weekday === weekday && !row.isClosed)
      .sort((left, right) => left.opensAt.localeCompare(right.opensAt))
      .map((row) => windowOf(timeZone, date, row.opensAt, row.closesAt))

    return {
      date,
      isClosed: windows.length === 0,
      closedReason: windows.length === 0 ? (holiday?.name ?? null) : null,
      windows,
    }
  })
}

function windowOf(
  timeZone: string,
  date: LocalDate,
  opensAt: string,
  closesAt: string,
): OpeningWindow {
  return {
    opensAt: wallToInstant(timeZone, date, opensAt),
    closesAt: wallToInstant(timeZone, date, closesAt),
    opensAtLocal: opensAt,
    closesAtLocal: closesAt,
  }
}

export interface OpenState {
  readonly isOpenNow: boolean
  /** End of the window the business is in right now. Null when closed. */
  readonly closesAtToday: Date | null
  /** Start of the next window. Null when closed and nothing found in the range. */
  readonly reopensAt: Date | null
}

export function openStateAt(days: readonly OpeningDay[], now: Date): OpenState {
  const at = now.getTime()

  for (const day of days) {
    for (const window of day.windows) {
      if (at >= window.opensAt.getTime() && at < window.closesAt.getTime()) {
        return { isOpenNow: true, closesAtToday: window.closesAt, reopensAt: null }
      }
    }
  }

  for (const day of days) {
    for (const window of day.windows) {
      if (window.opensAt.getTime() > at) {
        return { isOpenNow: false, closesAtToday: null, reopensAt: window.opensAt }
      }
    }
  }

  return { isOpenNow: false, closesAtToday: null, reopensAt: null }
}
