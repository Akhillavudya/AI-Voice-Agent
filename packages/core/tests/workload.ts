/**
 * The workload MASTER-PLAN 5.3 sizes the 50 ms budget against: a 14-day window, 4
 * staff, 200 existing appointments.
 *
 * Shared by `tests/availability.perf.test.ts` (which fails the build if the budget is
 * blown) and `bench/availability.bench.ts` (which reports the number). One definition,
 * so the benchmark cannot drift into measuring something easier than what is asserted.
 *
 * The generated calendar is deliberately unkind:
 *   - appointments are spread across all 14 days and all 4 staff, so no staff member's
 *     busy list is short enough to be scanned for free;
 *   - every service carries buffers, so no padding arithmetic is skipped;
 *   - a live hold sits on each staff member, so the hold path is exercised;
 *   - time off punches a hole in the middle of two shifts, so windows split;
 *   - one day is a half-day holiday and one is closed.
 */

import type { AvailabilityInput } from '../src/availability'
import { addLocalDays, type LocalDate, type Weekday } from '../src/time/timezone'
import type { BusyRow, HolidayRow, StaffScheduleRow, StaffTimeOffRow } from '../src/types'
import { at, everyDayHours, holiday, service, staff } from './fixtures'

const IST = 'Asia/Kolkata'

export const WORKLOAD_START: LocalDate = '2026-06-15'
export const WORKLOAD_DAYS = 14
export const WORKLOAD_STAFF = 4
export const WORKLOAD_APPOINTMENTS = 200

/** MASTER-PLAN 5.3: "This runs on the critical path. Budget: < 50 ms." */
export const BUDGET_MS = 50

/**
 * A deterministic PRNG, so the workload is identical on every machine and every run.
 * `Math.random()` here would make a flaky performance test and an unreproducible
 * benchmark, which is worse than no benchmark.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function buildWorkload(): AvailabilityInput {
  const random = mulberry32(20260615)

  const staffIds = Array.from({ length: WORKLOAD_STAFF }, (_, index) => `stylist-${index}`)
  const dates: LocalDate[] = Array.from({ length: WORKLOAD_DAYS }, (_, index) =>
    addLocalDays(WORKLOAD_START, index),
  )

  const staffSchedules: StaffScheduleRow[] = []
  for (const staffId of staffIds) {
    for (let weekday = 0; weekday < 7; weekday += 1) {
      // Two shifts a day with a lunch break, so every day splits into two windows and
      // the window loop runs twice as often as a naive fixture would make it.
      staffSchedules.push({
        staffId,
        weekday: weekday as Weekday,
        startsAt: '09:00',
        endsAt: '13:00',
      })
      staffSchedules.push({
        staffId,
        weekday: weekday as Weekday,
        startsAt: '14:00',
        endsAt: '20:00',
      })
    }
  }

  const busy: BusyRow[] = []
  for (let index = 0; index < WORKLOAD_APPOINTMENTS; index += 1) {
    const staffId = staffIds[index % staffIds.length] as string
    const date = dates[index % dates.length] as LocalDate
    // 09:00-19:00 in 30-minute steps, jittered so the busy list is not a neat grid the
    // cursor can stride through.
    const startMinute = 9 * 60 + Math.floor(random() * 20) * 30
    const startsAt = new Date(at(IST, date, '00:00').getTime() + startMinute * 60_000)

    busy.push({
      staffId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 45 * 60_000),
      bufferBeforeMin: 10,
      bufferAfterMin: 10,
      kind: 'appointment',
    })
  }

  // One live hold per staff member: the path that only exists because of 5.4.
  for (const [index, staffId] of staffIds.entries()) {
    const startsAt = at(IST, dates[index] as LocalDate, '15:30')
    busy.push({
      staffId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 45 * 60_000),
      bufferBeforeMin: 10,
      bufferAfterMin: 10,
      kind: 'hold',
    })
  }

  const timeOff: StaffTimeOffRow[] = [
    {
      staffId: staffIds[0] as string,
      startsAt: at(IST, dates[2] as LocalDate, '10:00'),
      endsAt: at(IST, dates[2] as LocalDate, '12:00'),
    },
    {
      staffId: staffIds[1] as string,
      startsAt: at(IST, dates[5] as LocalDate, '16:00'),
      endsAt: at(IST, dates[6] as LocalDate, '11:00'),
    },
  ]

  const holidays: HolidayRow[] = [
    holiday({ date: dates[8] as LocalDate, name: 'Closed' }),
    holiday({
      date: dates[9] as LocalDate,
      name: 'Half day',
      isClosed: false,
      opensAt: '10:00',
      closesAt: '14:00',
    }),
  ]

  return {
    timeZone: IST,
    now: at(IST, WORKLOAD_START, '08:00'),
    service: service({ durationMin: 45, bufferBeforeMin: 10, bufferAfterMin: 10 }),
    staff: staffIds.map((id, index) => staff(id, `Stylist ${index}`)),
    range: { from: WORKLOAD_START, to: addLocalDays(WORKLOAD_START, WORKLOAD_DAYS - 1) },
    businessHours: everyDayHours('09:00', '20:00'),
    holidays,
    staffSchedules,
    timeOff,
    busy,
    policy: { slotGranularityMin: 15, minNoticeMinutes: 60, maxAdvanceDays: 60 },
  }
}
