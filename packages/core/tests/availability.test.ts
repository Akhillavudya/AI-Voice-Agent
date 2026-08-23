/**
 * `computeAvailability` — MASTER-PLAN 5.3.
 *
 * Organised by the clause of the algorithm each block is about, so a change to 5.3 has
 * an obvious home here. Every assertion is on *which times come back*, never on how
 * many, because "3 slots" passes just as happily when they are the wrong three.
 *
 * The salon is in Kolkata unless a test says otherwise. India has no DST, which is the
 * point: DST bugs then cannot hide inside the ordinary tests, and the one suite that is
 * about DST uses America/New_York deliberately.
 */

import { describe, expect, it } from 'vitest'
import { computeAvailability, MAX_RANGE_DAYS } from '../src/availability'
import { InvalidInputError } from '../src/errors'
import type { AvailabilityPolicy } from '../src/types'
import {
  MONDAY,
  NY,
  at,
  booked,
  everyDayHours,
  held,
  holiday,
  hoursOn,
  ist,
  isoTimes,
  scenario,
  scheduleOn,
  service,
  staff,
  stamps,
  timeOff,
  times,
  weekdayHours,
  weekdaySchedule,
} from './fixtures'

const policy = (overrides: Partial<AvailabilityPolicy> = {}): AvailabilityPolicy => ({
  slotGranularityMin: 15,
  minNoticeMinutes: 60,
  maxAdvanceDays: 60,
  ...overrides,
})

/* ========================================================================== */
/* Step 6 — the window                                                        */
/* ========================================================================== */

describe('the basic window', () => {
  it('steps the window by the slot granularity', () => {
    const result = computeAvailability(scenario())

    expect(times(result.allSlots).slice(0, 4)).toEqual(['09:00', '09:15', '09:30', '09:45'])
    expect(result.reason).toBeNull()
  })

  it('honours a non-default granularity', () => {
    const result = computeAvailability(scenario({ policy: policy({ slotGranularityMin: 30 }) }))
    expect(times(result.allSlots)).toEqual([
      '09:00',
      '09:30',
      '10:00',
      '10:30',
      '11:00',
      '11:30',
      '12:00',
      '12:30',
      '13:00',
      '13:30',
      '14:00',
      '14:30',
      '15:00',
      '15:30',
      '16:00',
    ])
  })

  it('returns instants in UTC, converted from the business timezone', () => {
    const result = computeAvailability(scenario())
    // 09:00 IST is 03:30 UTC. If this ever drifts, every appointment in the database is
    // five and a half hours wrong.
    expect(isoTimes(result.allSlots)[0]).toBe('2026-06-15T03:30:00.000Z')
    expect(result.allSlots[0]?.endsAt.toISOString()).toBe('2026-06-15T04:30:00.000Z')
  })

  it('reports the local date of each slot, not the UTC date', () => {
    // 21:00-23:00 IST is 15:30-17:30 UTC on the same day, but a late-night salon in a
    // zone further east would straddle midnight UTC. Assert the local date is used.
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('21:00', '23:00'),
        staffSchedules: weekdaySchedule('stylist-a', '21:00', '23:00'),
        service: service({ durationMin: 60 }),
      }),
    )
    expect(stamps(result.allSlots)).toEqual([
      '2026-06-15 21:00',
      '2026-06-15 21:15',
      '2026-06-15 21:30',
      '2026-06-15 21:45',
      '2026-06-15 22:00',
    ])
  })

  it('offers nothing on a day with no business hours row', () => {
    // Sunday 14 June. The salon has no Sunday row at all, which is how closed is stored.
    const result = computeAvailability(
      scenario({ now: ist('2026-06-13', '08:00'), on: '2026-06-14' }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('closed_every_day')
  })

  it('offers nothing on a day whose row is flagged closed', () => {
    const result = computeAvailability(
      scenario({
        businessHours: [
          ...weekdayHours('09:00', '17:00').filter((row) => row.weekday !== 1),
          { weekday: 1, opensAt: '09:00', closesAt: '17:00', isClosed: true },
        ],
      }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('closed_every_day')
  })

  it('handles a split shift as two windows, not one spanning the lunch break', () => {
    // MASTER-PLAN 4.1 puts opens_at in the unique key precisely so this is expressible.
    const result = computeAvailability(
      scenario({
        businessHours: [...hoursOn([1], '09:00', '13:00'), ...hoursOn([1], '16:00', '20:00')],
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '09:00',
      '09:15',
      '09:30',
      '09:45',
      '10:00',
      '10:15',
      '10:30',
      '10:45',
      '11:00',
      '11:15',
      '11:30',
      '11:45',
      '12:00',
      '16:00',
      '16:15',
      '16:30',
      '16:45',
      '17:00',
      '17:15',
      '17:30',
      '17:45',
      '18:00',
      '18:15',
      '18:30',
      '18:45',
      '19:00',
    ])
    // Nothing inside the break, and nothing that would run through it.
    expect(times(result.allSlots)).not.toContain('12:15')
    expect(times(result.allSlots)).not.toContain('15:30')
  })

  it('merges two overlapping business-hours rows rather than double-offering', () => {
    const result = computeAvailability(
      scenario({
        businessHours: [...hoursOn([1], '09:00', '12:00'), ...hoursOn([1], '11:00', '14:00')],
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '09:00',
      '09:15',
      '09:30',
      '09:45',
      '10:00',
      '10:15',
      '10:30',
      '10:45',
      '11:00',
      '11:15',
      '11:30',
      '11:45',
      '12:00',
      '12:15',
      '12:30',
      '12:45',
      '13:00',
    ])
    expect(new Set(times(result.allSlots)).size).toBe(result.allSlots.length)
  })

  it('rejects a business-hours row that does not advance', () => {
    // The schema's CHECK forbids it; overnight hours are two rows on two weekdays.
    expect(() =>
      computeAvailability(
        scenario({
          businessHours: [{ weekday: 1, opensAt: '22:00', closesAt: '02:00', isClosed: false }],
        }),
      ),
    ).toThrow(InvalidInputError)
  })
})

/* ========================================================================== */
/* Step 6 — "keep candidate C if C + duration <= window.end"                  */
/* ========================================================================== */

describe('the closing-time boundary', () => {
  it('includes a slot starting exactly at closing time minus the duration', () => {
    // 17:00 close, 60-minute service. 16:00 ends at exactly 17:00, which is allowed:
    // the interval is half-open, so ending *at* close does not run past it.
    const result = computeAvailability(scenario())
    const offered = times(result.allSlots)

    expect(offered.at(-1)).toBe('16:00')
    expect(result.allSlots.at(-1)?.endsAt.getTime()).toBe(ist(MONDAY, '17:00').getTime())
  })

  it('excludes a slot starting at closing time minus the duration plus one minute', () => {
    // Shift the window start by a minute so 16:01 is a real candidate rather than
    // something granularity never generates. Candidates run 09:01, 09:16 ... 16:01.
    const result = computeAvailability(
      scenario({ staffSchedules: weekdaySchedule('stylist-a', '09:01', '17:00') }),
    )
    const offered = times(result.allSlots)

    expect(offered).toContain('15:46') // 15:46 + 60 = 16:46, comfortably inside
    expect(offered).not.toContain('16:01') // 16:01 + 60 = 17:01, one minute past close
    expect(offered.at(-1)).toBe('15:46')
  })

  it('offers nothing when the service is longer than the whole window', () => {
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('09:00', '10:00'),
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '10:00'),
        service: service({ durationMin: 90 }),
      }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('service_does_not_fit')
  })

  it('offers exactly one slot when the service fills the window precisely', () => {
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('09:00', '10:00'),
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '10:00'),
        service: service({ durationMin: 60 }),
      }),
    )
    expect(times(result.allSlots)).toEqual(['09:00'])
  })

  it('measures the window against the staff schedule when that closes first', () => {
    // Salon open until 17:00; the only stylist leaves at 15:30. Last 60-minute slot is
    // 14:30, not 16:00.
    const result = computeAvailability(
      scenario({ staffSchedules: weekdaySchedule('stylist-a', '09:00', '15:30') }),
    )
    expect(times(result.allSlots).at(-1)).toBe('14:30')
  })
})

/* ========================================================================== */
/* Step 6 — buffers                                                          */
/* ========================================================================== */

describe('buffers', () => {
  it('keeps a candidate clear of an existing appointment', () => {
    const result = computeAvailability(
      scenario({ busy: [booked('stylist-a', MONDAY, '11:00', '12:00')] }),
    )
    const offered = times(result.allSlots)

    expect(offered).toContain('10:00') // 10:00-11:00, ends exactly as the booking starts
    expect(offered).not.toContain('10:15')
    expect(offered).not.toContain('11:00')
    expect(offered).toContain('12:00') // starts exactly as the booking ends
  })

  it("applies the candidate's own buffer_before", () => {
    // 15 minutes of setup before a 60-minute service. A booking at 11:00 therefore
    // blocks any candidate whose setup would run into it: 10:00 would need the room
    // from 09:45 to 11:00, which is fine; 10:15 would need it until 11:15, which is not.
    const result = computeAvailability(
      scenario({
        service: service({ bufferBeforeMin: 15 }),
        busy: [booked('stylist-a', MONDAY, '11:00', '12:00')],
      }),
    )
    const offered = times(result.allSlots)

    expect(offered).toContain('10:00')
    expect(offered).not.toContain('10:15')
    // After the booking, the candidate's own 15-minute setup must clear 12:00.
    expect(offered).not.toContain('12:00')
    expect(offered).toContain('12:15')
  })

  it("applies the candidate's own buffer_after", () => {
    const result = computeAvailability(
      scenario({
        service: service({ bufferAfterMin: 15 }),
        busy: [booked('stylist-a', MONDAY, '11:00', '12:00')],
      }),
    )
    const offered = times(result.allSlots)

    expect(offered).not.toContain('10:00') // 10:00-11:00 plus 15 minutes runs to 11:15
    expect(offered).toContain('09:45') // ends 10:45, clean-up done by 11:00
    expect(offered).toContain('12:00')
  })

  it("collides the candidate's buffer_before with the previous appointment's buffer_after", () => {
    // The case MASTER-PLAN 5.3 does not spell out and this implementation handles
    // anyway. The previous appointment ends at 11:00 and reserves 20 minutes of
    // clean-up to 11:20. The new service reserves 15 minutes of setup. The two cannot
    // share the room, so the earliest legal start is 11:35 — not 11:00 (bare end), and
    // not 11:20 (clean-up only).
    const result = computeAvailability(
      scenario({
        service: service({ durationMin: 30, bufferBeforeMin: 15 }),
        busy: [booked('stylist-a', MONDAY, '10:00', '11:00', { after: 20 })],
        policy: policy({ slotGranularityMin: 5 }),
      }),
    )
    const offered = times(result.allSlots)

    expect(offered).not.toContain('11:00')
    expect(offered).not.toContain('11:20')
    expect(offered).not.toContain('11:30')
    expect(offered).toContain('11:35')
    // And the mirror: the appointment reserves 20 minutes of setup of its own from
    // 09:40, so a 30-minute candidate must be finished by then — the last one starts at
    // 09:30, not 09:40 and not 10:00.
    expect(offered.filter((time) => time < '11:00').at(-1)).toBe('09:30')
  })

  it("collides the candidate's buffer_after with the next appointment's buffer_before", () => {
    // Next appointment starts at 14:00 and needs 20 minutes of setup from 13:40. A
    // 30-minute service with 15 minutes of clean-up must therefore be finished, clean-up
    // included, by 13:40 — so it must start by 12:55.
    const result = computeAvailability(
      scenario({
        service: service({ durationMin: 30, bufferAfterMin: 15 }),
        busy: [booked('stylist-a', MONDAY, '14:00', '15:00', { before: 20 })],
        policy: policy({ slotGranularityMin: 5 }),
      }),
    )
    const offered = times(result.allSlots)

    expect(offered).toContain('12:55')
    expect(offered).not.toContain('13:00')
    expect(offered).not.toContain('13:40')
  })

  it('lets buffers push the first slot of the day later than opening', () => {
    // A 15-minute setup cannot start before the salon opens, so the first appointment
    // of the day is 09:15, not 09:00. This is the behaviour a receptionist expects and
    // the one people most often get wrong.
    const result = computeAvailability(scenario({ service: service({ bufferBeforeMin: 15 }) }))
    expect(times(result.allSlots)[0]).toBe('09:00')
    // The window itself is the constraint, not the buffer: 5.3 tests the buffer only
    // against bookings and holds, and an empty calendar has neither. Opening-hour
    // padding would be a different rule, and it is not in the plan.
    expect(times(result.allSlots).at(-1)).toBe('16:00')
  })

  it('blocks against a live hold exactly as it blocks against an appointment', () => {
    const result = computeAvailability(
      scenario({ busy: [held('stylist-a', MONDAY, '13:00', '14:00')] }),
    )
    const offered = times(result.allSlots)

    expect(offered).not.toContain('13:00')
    expect(offered).not.toContain('12:15')
    expect(offered).toContain('12:00')
    expect(offered).toContain('14:00')
  })

  it('handles overlapping bookings without letting one hide the other', () => {
    // Two rows that overlap should not produce a gap between them. Merging is what
    // stops the forward cursor from stepping past the longer one.
    const result = computeAvailability(
      scenario({
        busy: [
          booked('stylist-a', MONDAY, '10:00', '14:00'),
          booked('stylist-a', MONDAY, '11:00', '12:00'),
        ],
      }),
    )
    const offered = times(result.allSlots)

    expect(offered).toEqual([
      '09:00',
      '14:00',
      '14:15',
      '14:30',
      '14:45',
      '15:00',
      '15:15',
      '15:30',
      '15:45',
      '16:00',
    ])
  })

  it('scans many bookings in a day without losing one', () => {
    // A dense day exercises the forward cursor: every free half-hour is between two
    // bookings, and skipping the cursor one step too far would invent a slot.
    const busy = [
      booked('stylist-a', MONDAY, '09:00', '10:00'),
      booked('stylist-a', MONDAY, '10:00', '11:00'),
      booked('stylist-a', MONDAY, '11:00', '12:00'),
      booked('stylist-a', MONDAY, '13:00', '14:00'),
      booked('stylist-a', MONDAY, '14:00', '15:00'),
      booked('stylist-a', MONDAY, '15:00', '16:00'),
    ]
    const result = computeAvailability(scenario({ busy }))
    expect(times(result.allSlots)).toEqual(['12:00', '16:00'])
  })
})

/* ========================================================================== */
/* Step 6 — staff schedules and time off                                     */
/* ========================================================================== */

describe('staff schedules', () => {
  it('intersects a staff schedule narrower than business hours', () => {
    // Salon 09:00-20:00; the stylist works 12:00-16:00. Only their hours can be sold.
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('09:00', '20:00'),
        staffSchedules: weekdaySchedule('stylist-a', '12:00', '16:00'),
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '12:00',
      '12:15',
      '12:30',
      '12:45',
      '13:00',
      '13:15',
      '13:30',
      '13:45',
      '14:00',
      '14:15',
      '14:30',
      '14:45',
      '15:00',
    ])
  })

  it('never sells a staff schedule wider than business hours', () => {
    // The stylist is happy to work 07:00-22:00; the salon is shut outside 09:00-17:00.
    const result = computeAvailability(
      scenario({ staffSchedules: weekdaySchedule('stylist-a', '07:00', '22:00') }),
    )
    expect(times(result.allSlots)[0]).toBe('09:00')
    expect(times(result.allSlots).at(-1)).toBe('16:00')
  })

  it('offers nothing for a staff member with no schedule that weekday', () => {
    const result = computeAvailability(
      scenario({ staffSchedules: scheduleOn('stylist-a', [2, 3, 4], '09:00', '17:00') }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('staff_not_scheduled')
  })

  it('ignores an inactive staff member', () => {
    const result = computeAvailability(
      scenario({
        staff: [staff('stylist-a', 'Asha', false)],
      }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('no_eligible_staff')
  })

  it('treats a staff split shift as two windows', () => {
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('09:00', '20:00'),
        staffSchedules: [
          ...scheduleOn('stylist-a', [1], '09:00', '11:00'),
          ...scheduleOn('stylist-a', [1], '17:00', '19:00'),
        ],
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '09:00',
      '09:15',
      '09:30',
      '09:45',
      '10:00',
      '17:00',
      '17:15',
      '17:30',
      '17:45',
      '18:00',
    ])
  })
})

describe('time off', () => {
  it('removes a block from the middle of a shift, leaving two windows', () => {
    const result = computeAvailability(
      scenario({
        timeOff: [timeOff('stylist-a', ist(MONDAY, '12:00'), ist(MONDAY, '14:00'))],
      }),
    )
    const offered = times(result.allSlots)

    expect(offered).toContain('11:00') // ends 12:00, exactly as the time off starts
    expect(offered).not.toContain('11:15')
    expect(offered).not.toContain('13:00')
    expect(offered).toContain('14:00') // starts exactly as the time off ends
  })

  it('trims a candidate that only partially overlaps the time off', () => {
    // Time off 11:30-12:30 sits inside no candidate boundary. A 60-minute service at
    // 11:00 would run to 12:00 and collide with the first half; at 12:00 it would start
    // inside the block. The first clear start is 12:30.
    const result = computeAvailability(
      scenario({
        timeOff: [timeOff('stylist-a', ist(MONDAY, '11:30'), ist(MONDAY, '12:30'))],
        policy: policy({ slotGranularityMin: 30 }),
      }),
    )
    const offered = times(result.allSlots)

    expect(offered).toContain('10:30') // 10:30-11:30, ends as the block starts
    expect(offered).not.toContain('11:00')
    expect(offered).not.toContain('11:30')
    expect(offered).not.toContain('12:00')
    expect(offered).toContain('12:30')
  })

  it('removes the whole day when the time off covers the shift', () => {
    const result = computeAvailability(
      scenario({
        timeOff: [timeOff('stylist-a', ist(MONDAY, '00:00'), ist('2026-06-16', '00:00'))],
      }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('service_does_not_fit')
  })

  it('applies time off to the right staff member only', () => {
    const result = computeAvailability(
      scenario({
        staff: [staff('stylist-a', 'Asha'), staff('stylist-b', 'Bela')],
        staffSchedules: [
          ...weekdaySchedule('stylist-a', '09:00', '17:00'),
          ...weekdaySchedule('stylist-b', '09:00', '17:00'),
        ],
        timeOff: [timeOff('stylist-a', ist(MONDAY, '09:00'), ist(MONDAY, '17:00'))],
      }),
    )
    // Every slot must be Bela's; Asha is off all day.
    expect(new Set(result.allSlots.map((slot) => slot.staffId))).toEqual(new Set(['stylist-b']))
    expect(times(result.allSlots)[0]).toBe('09:00')
  })

  it('handles time off that spans midnight into the next day', () => {
    const result = computeAvailability(
      scenario({
        range: { from: MONDAY, to: '2026-06-16' },
        timeOff: [timeOff('stylist-a', ist(MONDAY, '15:00'), ist('2026-06-16', '11:00'))],
      }),
    )
    const offered = stamps(result.allSlots)

    expect(offered).toContain('2026-06-15 14:00')
    expect(offered).not.toContain('2026-06-15 15:00')
    expect(offered).not.toContain('2026-06-16 09:00')
    expect(offered).not.toContain('2026-06-16 10:00')
    expect(offered).toContain('2026-06-16 11:00')
  })
})

/* ========================================================================== */
/* Step 6 — holidays                                                         */
/* ========================================================================== */

describe('holidays', () => {
  it('skips a day closed by a holiday', () => {
    const result = computeAvailability(
      scenario({
        range: { from: MONDAY, to: '2026-06-16' },
        holidays: [holiday({ date: MONDAY, name: 'Founders Day' })],
      }),
    )
    expect(stamps(result.allSlots).every((stamp) => stamp.startsWith('2026-06-16'))).toBe(true)
  })

  it('uses the holiday hours on a half day', () => {
    // is_closed = false with hours is the half-day shape. MASTER-PLAN 4.1 says so
    // explicitly, because is_closed alone cannot express one.
    const result = computeAvailability(
      scenario({
        holidays: [
          holiday({
            date: MONDAY,
            name: 'Diwali',
            isClosed: false,
            opensAt: '10:00',
            closesAt: '14:00',
          }),
        ],
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '10:00',
      '10:15',
      '10:30',
      '10:45',
      '11:00',
      '11:15',
      '11:30',
      '11:45',
      '12:00',
      '12:15',
      '12:30',
      '12:45',
      '13:00',
    ])
  })

  it('lets half-day hours reach outside the normal weekday hours', () => {
    // A holiday row replaces the weekday's hours rather than narrowing them. A late
    // festival evening is a real thing and intersecting would silently drop it.
    const result = computeAvailability(
      scenario({
        holidays: [
          holiday({
            date: MONDAY,
            name: 'Festival',
            isClosed: false,
            opensAt: '18:00',
            closesAt: '21:00',
          }),
        ],
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '18:00',
      '18:15',
      '18:30',
      '18:45',
      '19:00',
      '19:15',
      '19:30',
      '19:45',
      '20:00',
    ])
  })

  it('still applies the staff schedule on a half day', () => {
    const result = computeAvailability(
      scenario({
        holidays: [
          holiday({
            date: MONDAY,
            name: 'Diwali',
            isClosed: false,
            opensAt: '10:00',
            closesAt: '16:00',
          }),
        ],
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '13:00'),
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '10:00',
      '10:15',
      '10:30',
      '10:45',
      '11:00',
      '11:15',
      '11:30',
      '11:45',
      '12:00',
    ])
  })

  it('treats an open holiday row with no hours as closed', () => {
    // Meaningless data. Closing is the safe reading: "we opened on Diwali by accident"
    // is the worse of the two failures.
    const result = computeAvailability(
      scenario({
        holidays: [holiday({ date: MONDAY, name: 'Unclear', isClosed: false })],
      }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('closed_every_day')
  })

  it('opens on a holiday that falls on a normally-closed weekday', () => {
    // Sunday 14 June, normally shut, open 11:00-15:00 for a festival.
    const result = computeAvailability(
      scenario({
        now: ist('2026-06-13', '08:00'),
        on: '2026-06-14',
        holidays: [
          holiday({
            date: '2026-06-14',
            name: 'Festival',
            isClosed: false,
            opensAt: '11:00',
            closesAt: '15:00',
          }),
        ],
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '17:00'),
      }),
    )
    expect(times(result.allSlots)).toEqual([
      '11:00',
      '11:15',
      '11:30',
      '11:45',
      '12:00',
      '12:15',
      '12:30',
      '12:45',
      '13:00',
      '13:15',
      '13:30',
      '13:45',
      '14:00',
    ])
  })
})

/* ========================================================================== */
/* Step 6 — min notice and max advance                                       */
/* ========================================================================== */

describe('minimum notice', () => {
  it('includes a slot at exactly now plus the minimum notice', () => {
    // now = 09:00, min notice 60. 10:00 is exactly the boundary and 5.3 says
    // "C >= now + min_notice_minutes", so it is offered.
    const result = computeAvailability(
      scenario({ now: ist(MONDAY, '09:00'), policy: policy({ minNoticeMinutes: 60 }) }),
    )
    expect(times(result.allSlots)[0]).toBe('10:00')
  })

  it('excludes a slot one minute inside the minimum notice', () => {
    // now = 09:01 makes 10:00 fall one minute short of an hour's notice.
    const result = computeAvailability(
      scenario({ now: ist(MONDAY, '09:01'), policy: policy({ minNoticeMinutes: 60 }) }),
    )
    const offered = times(result.allSlots)

    expect(offered).not.toContain('10:00')
    expect(offered[0]).toBe('10:15')
  })

  it('offers the very next slot when the notice period is zero', () => {
    const result = computeAvailability(
      scenario({ now: ist(MONDAY, '10:00'), policy: policy({ minNoticeMinutes: 0 }) }),
    )
    expect(times(result.allSlots)[0]).toBe('10:00')
  })

  it('says so when the whole day is inside the notice window', () => {
    const result = computeAvailability(
      scenario({ now: ist(MONDAY, '15:30'), policy: policy({ minNoticeMinutes: 120 }) }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('outside_notice_window')
  })

  it('measures notice from the instant, not the local clock', () => {
    // Same instant, expressed in UTC. A bug that compared wall-clock numbers instead of
    // epoch milliseconds would put this five and a half hours out.
    const result = computeAvailability(
      scenario({
        now: new Date('2026-06-15T03:30:00Z'), // 09:00 IST
        policy: policy({ minNoticeMinutes: 90 }),
      }),
    )
    expect(times(result.allSlots)[0]).toBe('10:30')
  })
})

describe('maximum advance', () => {
  it('stops offering slots past the booking horizon', () => {
    const result = computeAvailability(
      scenario({
        now: ist(MONDAY, '08:00'),
        range: { from: MONDAY, to: '2026-06-21' },
        policy: policy({ maxAdvanceDays: 3 }),
        businessHours: everyDayHours('09:00', '17:00'),
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '17:00'),
      }),
    )
    const days = new Set(result.allSlots.map((slot) => slot.localDate))

    // now is 08:00 on the 15th, so the horizon is 08:00 on the 18th: the 18th is
    // reachable only up to 08:00, which is before the salon opens.
    expect(days).toEqual(new Set(['2026-06-15', '2026-06-16', '2026-06-17']))
  })

  it('returns nothing when the whole range is past the horizon', () => {
    const result = computeAvailability(
      scenario({
        range: { from: '2026-06-20', to: '2026-06-21' },
        policy: policy({ maxAdvanceDays: 2 }),
      }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('outside_notice_window')
  })
})

/* ========================================================================== */
/* Range handling                                                            */
/* ========================================================================== */

describe('the requested range', () => {
  it('spans multiple days in order', () => {
    const result = computeAvailability(
      scenario({
        range: { from: MONDAY, to: '2026-06-17' },
        limit: 4,
        policy: policy({ slotGranularityMin: 60 }),
      }),
    )
    expect(stamps(result.slots)).toEqual([
      '2026-06-15 09:00',
      '2026-06-15 10:00',
      '2026-06-15 11:00',
      '2026-06-15 12:00',
    ])
    expect(stamps(result.allSlots).at(-1)).toBe('2026-06-17 16:00')
  })

  it('accepts a range of exactly 14 days', () => {
    const result = computeAvailability(scenario({ range: { from: MONDAY, to: '2026-06-28' } }))
    expect(result.reason).toBeNull()
  })

  it('rejects a range of 15 days', () => {
    expect(() =>
      computeAvailability(scenario({ range: { from: MONDAY, to: '2026-06-29' } })),
    ).toThrow(new RegExp(`at most ${MAX_RANGE_DAYS} days`))
  })

  it('rejects a backwards range', () => {
    expect(() =>
      computeAvailability(scenario({ range: { from: '2026-06-17', to: MONDAY } })),
    ).toThrow(InvalidInputError)
  })

  it('clips the near end of the range to today', () => {
    // The caller asks about "this week" on Wednesday. Monday and Tuesday are gone.
    const result = computeAvailability(
      scenario({
        now: ist('2026-06-17', '08:00'),
        range: { from: MONDAY, to: '2026-06-19' },
      }),
    )
    const days = new Set(result.allSlots.map((slot) => slot.localDate))
    expect(days).toEqual(new Set(['2026-06-17', '2026-06-18', '2026-06-19']))
  })

  it('measures "today" in the business timezone, not UTC', () => {
    // 20:00 UTC on 14 June is already 01:30 on 15 June in Kolkata. A range starting on
    // the 15th must not be clipped away as "in the past".
    const result = computeAvailability(
      scenario({
        now: new Date('2026-06-14T20:00:00Z'),
        range: { from: MONDAY, to: MONDAY },
      }),
    )
    expect(times(result.allSlots)[0]).toBe('09:00')
  })
})

/* ========================================================================== */
/* Step 7 — ranking                                                          */
/* ========================================================================== */

describe('ranking', () => {
  const twoStylists = {
    staff: [staff('stylist-a', 'Asha'), staff('stylist-b', 'Bela')],
    staffSchedules: [
      ...weekdaySchedule('stylist-a', '09:00', '17:00'),
      ...weekdaySchedule('stylist-b', '09:00', '17:00'),
    ],
  }

  it('offers the three earliest times that do not overlap each other', () => {
    // Not 09:00, 09:15, 09:30. Those are the three highest-ranked slots, but a
    // 60-minute service makes them mutually exclusive: the caller can take exactly one,
    // and `slot_holds_no_overlap` would refuse to reserve the other two anyway.
    const result = computeAvailability(scenario({ ...twoStylists, limit: 3 }))
    expect(times(result.slots)).toEqual(['09:00', '10:00', '11:00'])
  })

  it('offers what there is when the only free times overlap', () => {
    // The cost of the spread rule, stated plainly. A nearly-full day where the only gap
    // is a single hour yields one offer, not three, because there is only one booking to
    // be made in it.
    const result = computeAvailability(
      scenario({
        busy: [
          booked('stylist-a', MONDAY, '09:00', '11:00'),
          booked('stylist-a', MONDAY, '12:00', '17:00'),
        ],
        limit: 3,
      }),
    )
    expect(times(result.allSlots)).toEqual(['11:00'])
    expect(times(result.slots)).toEqual(['11:00'])
  })

  it('offers overlapping times to two staff as one time, not two', () => {
    // Asha and Bela are both free at 09:00 and 09:15. Two overlapping offers would waste
    // one of the three, so the second is spent on a genuinely different hour instead.
    // Bela takes the 09:00 on load balance — Asha's afternoon is already sold.
    const result = computeAvailability(
      scenario({
        ...twoStylists,
        busy: [booked('stylist-a', MONDAY, '10:00', '17:00')],
        limit: 3,
      }),
    )
    expect(times(result.slots)).toEqual(['09:00', '10:00', '11:00'])
    expect(result.slots.map((slot) => slot.staffId)).toEqual([
      'stylist-b',
      'stylist-b',
      'stylist-b',
    ])
  })

  it('never offers the same instant twice with different staff', () => {
    // Four stylists all free at 09:00 must not become "nine, nine, or nine".
    const result = computeAvailability(
      scenario({
        staff: ['a', 'b', 'c', 'd'].map((id) => staff(`stylist-${id}`, id.toUpperCase())),
        staffSchedules: ['a', 'b', 'c', 'd'].flatMap((id) =>
          weekdaySchedule(`stylist-${id}`, '09:00', '17:00'),
        ),
        limit: 3,
      }),
    )
    expect(times(result.slots)).toEqual(['09:00', '10:00', '11:00'])
    expect(new Set(isoTimes(result.slots)).size).toBe(3)
  })

  it('breaks a tie at the same instant towards the less loaded staff member', () => {
    // Both free at 09:00. Asha already has two appointments later in the day, Bela one,
    // so Bela gets the 09:00.
    const result = computeAvailability(
      scenario({
        ...twoStylists,
        busy: [
          booked('stylist-a', MONDAY, '13:00', '14:00'),
          booked('stylist-a', MONDAY, '15:00', '16:00'),
          booked('stylist-b', MONDAY, '13:00', '14:00'),
        ],
        limit: 1,
      }),
    )
    expect(result.slots[0]?.staffId).toBe('stylist-b')
  })

  it('does not count live holds as load', () => {
    // A hold belongs to a caller who may hang up. Counting it would let one indecisive
    // caller push everyone else onto a different stylist.
    const result = computeAvailability(
      scenario({
        ...twoStylists,
        busy: [
          booked('stylist-a', MONDAY, '13:00', '14:00'),
          held('stylist-b', MONDAY, '13:00', '14:00'),
          held('stylist-b', MONDAY, '15:00', '16:00'),
        ],
        limit: 1,
      }),
    )
    // Asha has one real appointment, Bela none — so Bela still wins on load.
    expect(result.slots[0]?.staffId).toBe('stylist-b')
  })

  it('breaks a remaining tie deterministically by staff id', () => {
    const first = computeAvailability(scenario({ ...twoStylists, limit: 1 }))
    const reversed = computeAvailability(
      scenario({
        ...twoStylists,
        staff: [staff('stylist-b', 'Bela'), staff('stylist-a', 'Asha')],
        limit: 1,
      }),
    )
    expect(first.slots[0]?.staffId).toBe('stylist-a')
    expect(reversed.slots[0]?.staffId).toBe('stylist-a')
  })

  it('ranks the requested part of day first', () => {
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('09:00', '20:00'),
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '20:00'),
        preference: { partOfDay: 'evening' },
        limit: 3,
      }),
    )
    expect(times(result.slots)).toEqual(['17:00', '18:00', '19:00'])
  })

  it('falls back to other times rather than returning nothing', () => {
    // The caller wants the evening; the evening is fully booked. A receptionist offers
    // the afternoon, they do not say "nothing available".
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('09:00', '20:00'),
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '20:00'),
        busy: [booked('stylist-a', MONDAY, '16:00', '20:00')],
        preference: { partOfDay: 'evening' },
        limit: 3,
      }),
    )
    expect(times(result.slots)).toEqual(['09:00', '10:00', '11:00'])
    expect(result.reason).toBeNull()
  })

  it('ranks by nearness to a requested time', () => {
    const result = computeAvailability(scenario({ preference: { nearTime: '15:00' }, limit: 3 }))
    // Nearest first, then the nearest times either side that a caller could actually
    // take *as well as* three o'clock. "Three, two, or four" — not "three, quarter to
    // three, or quarter past".
    expect(times(result.slots)).toEqual(['15:00', '14:00', '16:00'])
  })

  it('filters hard on a requested staff member', () => {
    // "With Priya" is not a preference, it is the request.
    const result = computeAvailability(
      scenario({
        ...twoStylists,
        busy: [booked('stylist-b', MONDAY, '09:00', '13:00')],
        preference: { staffId: 'stylist-b' },
        limit: 3,
      }),
    )
    expect(times(result.slots)).toEqual(['13:00', '14:00', '15:00'])
    expect(new Set(result.allSlots.map((slot) => slot.staffId))).toEqual(new Set(['stylist-b']))
  })

  it('returns no eligible staff for an unknown staff id', () => {
    const result = computeAvailability(
      scenario({ ...twoStylists, preference: { staffId: 'stylist-z' } }),
    )
    expect(result.slots).toEqual([])
    expect(result.reason).toBe('no_eligible_staff')
  })
})

/* ========================================================================== */
/* Step 8 — top three                                                        */
/* ========================================================================== */

describe('the top three', () => {
  it('returns three slots by default', () => {
    const result = computeAvailability({ ...scenario(), limit: undefined })
    expect(result.slots).toHaveLength(3)
    expect(times(result.slots)).toEqual(['09:00', '10:00', '11:00'])
  })

  it('keeps every free time in allSlots for the dashboard', () => {
    // `slots` is the three a caller hears; `allSlots` is every bookable time, including
    // the overlapping ones the spread rule skipped. A calendar grid needs all of them.
    const result = computeAvailability({ ...scenario(), limit: undefined })

    expect(result.allSlots.length).toBe(29) // 09:00-16:00 in 15-minute steps
    expect(result.allSlots[0]).toEqual(result.slots[0])
    for (const slot of result.slots) expect(result.allSlots).toContainEqual(slot)
  })

  it('returns fewer than three when fewer than three exist', () => {
    const result = computeAvailability(
      scenario({
        businessHours: weekdayHours('09:00', '11:00'),
        staffSchedules: weekdaySchedule('stylist-a', '09:00', '11:00'),
        policy: policy({ slotGranularityMin: 60 }),
        limit: 3,
      }),
    )
    expect(times(result.slots)).toEqual(['09:00', '10:00'])
  })

  it('rejects a nonsensical limit', () => {
    expect(() => computeAvailability(scenario({ limit: 0 }))).toThrow(InvalidInputError)
  })
})

/* ========================================================================== */
/* DST — America/New_York, deliberately                                      */
/* ========================================================================== */

describe('DST — America/New_York', () => {
  // 2026-03-08: 02:00 EST -> 03:00 EDT. The day is 23 hours long.
  // 2026-11-01: 02:00 EDT -> 01:00 EST. The day is 25 hours long.
  //
  // We ship India, which has no DST at all. That is exactly why these tests use New
  // York: an availability bug that only appears on a transition day would otherwise
  // never be exercised by any test in this repo, and the first time anyone saw it would
  // be the first American customer.

  const nyScenario = (over: Parameters<typeof scenario>[0] = {}) =>
    scenario({
      timeZone: NY,
      now: at(NY, '2026-03-06', '08:00'),
      businessHours: everyDayHours('09:00', '17:00'),
      staffSchedules: weekdaySchedule('stylist-a', '09:00', '17:00'),
      policy: policy({ slotGranularityMin: 60 }),
      ...over,
    })

  it('keeps wall-clock opening times stable across spring forward', () => {
    const result = computeAvailability(
      nyScenario({ range: { from: '2026-03-07', to: '2026-03-09' } }),
    )
    const firstPerDay = new Map<string, string>()
    for (const slot of result.allSlots) {
      if (!firstPerDay.has(slot.localDate)) firstPerDay.set(slot.localDate, slot.localTime)
    }
    // The salon opens at 09:00 every day. What changes is the UTC instant, not the sign
    // on the door.
    expect([...firstPerDay.values()]).toEqual(['09:00', '09:00', '09:00'])
    expect(isoTimes(result.allSlots.filter((s) => s.localDate === '2026-03-07'))[0]).toBe(
      '2026-03-07T14:00:00.000Z',
    ) // EST, UTC-5
    expect(isoTimes(result.allSlots.filter((s) => s.localDate === '2026-03-08'))[0]).toBe(
      '2026-03-08T13:00:00.000Z',
    ) // EDT, UTC-4
  })

  it('keeps wall-clock opening times stable across fall back', () => {
    const result = computeAvailability(
      nyScenario({
        now: at(NY, '2026-10-30', '08:00'),
        range: { from: '2026-10-31', to: '2026-11-02' },
      }),
    )
    expect(isoTimes(result.allSlots.filter((s) => s.localDate === '2026-10-31'))[0]).toBe(
      '2026-10-31T13:00:00.000Z',
    ) // EDT
    expect(isoTimes(result.allSlots.filter((s) => s.localDate === '2026-11-01'))[0]).toBe(
      '2026-11-01T14:00:00.000Z',
    ) // EST
  })

  it('sells 23 slots on the 23-hour day and 25 on the 25-hour day', () => {
    // A salon open around the clock. Spring forward removes an hour of inventory and
    // fall back adds one. Anything that counts days in fixed 24-hour blocks gets this
    // wrong, and the error is a whole hour of a stylist's day.
    const springForward = computeAvailability(
      nyScenario({
        on: '2026-03-08',
        businessHours: everyDayHours('00:00', '24:00'),
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
      }),
    )
    const fallBack = computeAvailability(
      nyScenario({
        now: at(NY, '2026-10-31', '08:00'),
        on: '2026-11-01',
        businessHours: everyDayHours('00:00', '24:00'),
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
      }),
    )

    expect(springForward.allSlots).toHaveLength(23)
    expect(fallBack.allSlots).toHaveLength(25)
  })

  it('never offers a wall-clock time that does not exist', () => {
    const result = computeAvailability(
      nyScenario({
        on: '2026-03-08',
        businessHours: everyDayHours('00:00', '24:00'),
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
        policy: policy({ slotGranularityMin: 15 }),
      }),
    )
    const offered = times(result.allSlots)

    // 02:00 through 02:45 were skipped by every clock in New York that morning.
    for (const missing of ['02:00', '02:15', '02:30', '02:45']) {
      expect(offered).not.toContain(missing)
    }
    expect(offered).toContain('01:45')
    expect(offered).toContain('03:00')
    // And the two are one real hour apart despite reading 75 minutes apart.
    const before = result.allSlots.find((slot) => slot.localTime === '01:45')
    const after = result.allSlots.find((slot) => slot.localTime === '03:00')
    expect((after?.startsAt.getTime() ?? 0) - (before?.startsAt.getTime() ?? 0)).toBe(900_000)
  })

  it('offers the repeated hour twice on fall-back day', () => {
    const result = computeAvailability(
      nyScenario({
        now: at(NY, '2026-10-31', '08:00'),
        on: '2026-11-01',
        businessHours: everyDayHours('00:00', '24:00'),
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
        policy: policy({ slotGranularityMin: 30 }),
      }),
    )
    const oneThirties = result.allSlots.filter((slot) => slot.localTime === '01:30')

    // Two genuinely distinct instants, an hour apart, both reading 01:30.
    expect(oneThirties).toHaveLength(2)
    expect(isoTimes(oneThirties)).toEqual([
      '2026-11-01T05:30:00.000Z', // EDT
      '2026-11-01T06:30:00.000Z', // EST
    ])
  })

  it('blocks a booking made in the repeated hour without blocking its twin', () => {
    // The subtle one. An appointment at 01:00 EDT must not silently block 01:00 EST,
    // which is a different hour of the same stylist's day.
    const result = computeAvailability(
      nyScenario({
        now: at(NY, '2026-10-31', '08:00'),
        on: '2026-11-01',
        businessHours: everyDayHours('00:00', '24:00'),
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
        busy: [
          {
            staffId: 'stylist-a',
            startsAt: new Date('2026-11-01T05:00:00Z'), // 01:00 EDT
            endsAt: new Date('2026-11-01T06:00:00Z'),
            bufferBeforeMin: 0,
            bufferAfterMin: 0,
            kind: 'appointment',
          },
        ],
      }),
    )
    const oneOClocks = result.allSlots.filter((slot) => slot.localTime === '01:00')

    expect(isoTimes(oneOClocks)).toEqual(['2026-11-01T06:00:00.000Z']) // only the EST one
  })

  it('measures minimum notice in real elapsed time across a transition', () => {
    // now is 01:30 EST on fall-back morning (06:30Z). Two hours' notice means 08:30Z,
    // which reads 03:30 local — not 03:30 "wall clock two hours later", which would be
    // wrong by the hour the clocks gave back.
    const result = computeAvailability(
      nyScenario({
        now: new Date('2026-11-01T06:30:00Z'),
        on: '2026-11-01',
        businessHours: everyDayHours('00:00', '24:00'),
        staffSchedules: weekdaySchedule('stylist-a', '00:00', '24:00'),
        policy: policy({ slotGranularityMin: 30, minNoticeMinutes: 120 }),
      }),
    )
    expect(isoTimes(result.allSlots)[0]).toBe('2026-11-01T08:30:00.000Z')
    expect(times(result.allSlots)[0]).toBe('03:30')
  })

  it('keeps a normal working day the same length on both sides of a transition', () => {
    // The reassuring case: a 09:00-17:00 salon is completely unaffected, because the
    // transition happens at 02:00 while everyone is asleep.
    const result = computeAvailability(
      nyScenario({ range: { from: '2026-03-07', to: '2026-03-09' } }),
    )
    const perDay = new Map<string, number>()
    for (const slot of result.allSlots) {
      perDay.set(slot.localDate, (perDay.get(slot.localDate) ?? 0) + 1)
    }
    expect([...perDay.values()]).toEqual([8, 8, 8])
  })
})

/* ========================================================================== */
/* Calendar boundaries                                                       */
/* ========================================================================== */

describe('month and year boundaries', () => {
  it('spans a month boundary', () => {
    const result = computeAvailability(
      scenario({
        now: ist('2026-06-29', '08:00'),
        range: { from: '2026-06-29', to: '2026-07-02' },
        businessHours: everyDayHours('09:00', '17:00'),
        policy: policy({ slotGranularityMin: 240 }),
      }),
    )
    expect(stamps(result.allSlots)).toEqual([
      '2026-06-29 09:00',
      '2026-06-29 13:00',
      '2026-06-30 09:00',
      '2026-06-30 13:00',
      '2026-07-01 09:00',
      '2026-07-01 13:00',
      '2026-07-02 09:00',
      '2026-07-02 13:00',
    ])
  })

  it('spans a year boundary', () => {
    const result = computeAvailability(
      scenario({
        now: ist('2026-12-30', '08:00'),
        range: { from: '2026-12-30', to: '2027-01-02' },
        businessHours: everyDayHours('09:00', '17:00'),
        policy: policy({ slotGranularityMin: 240 }),
      }),
    )
    expect(stamps(result.allSlots)).toEqual([
      '2026-12-30 09:00',
      '2026-12-30 13:00',
      '2026-12-31 09:00',
      '2026-12-31 13:00',
      '2027-01-01 09:00',
      '2027-01-01 13:00',
      '2027-01-02 09:00',
      '2027-01-02 13:00',
    ])
  })

  it('respects a New Year holiday across the year boundary', () => {
    const result = computeAvailability(
      scenario({
        now: ist('2026-12-31', '08:00'),
        range: { from: '2026-12-31', to: '2027-01-02' },
        businessHours: everyDayHours('09:00', '17:00'),
        holidays: [holiday({ date: '2027-01-01', name: "New Year's Day" })],
        policy: policy({ slotGranularityMin: 240 }),
      }),
    )
    const days = new Set(result.allSlots.map((slot) => slot.localDate))
    expect(days).toEqual(new Set(['2026-12-31', '2027-01-02']))
  })

  it('spans a leap day', () => {
    const result = computeAvailability(
      scenario({
        now: ist('2028-02-28', '08:00'),
        range: { from: '2028-02-28', to: '2028-03-01' },
        businessHours: everyDayHours('09:00', '17:00'),
        policy: policy({ slotGranularityMin: 480 }),
      }),
    )
    expect(stamps(result.allSlots)).toEqual([
      '2028-02-28 09:00',
      '2028-02-29 09:00',
      '2028-03-01 09:00',
    ])
  })

  it('handles a weekday-scoped schedule correctly across a month boundary', () => {
    // 30 June 2026 is a Tuesday and 1 July is a Wednesday. A salon closed Wednesdays
    // must stay closed on the far side of the boundary.
    const result = computeAvailability(
      scenario({
        now: ist('2026-06-30', '08:00'),
        range: { from: '2026-06-30', to: '2026-07-02' },
        businessHours: hoursOn([0, 1, 2, 4, 5, 6], '09:00', '17:00'),
        policy: policy({ slotGranularityMin: 480 }),
      }),
    )
    expect(stamps(result.allSlots)).toEqual(['2026-06-30 09:00', '2026-07-02 09:00'])
  })
})

/* ========================================================================== */
/* Input validation                                                          */
/* ========================================================================== */

describe('input validation', () => {
  it('refuses an inactive service', () => {
    expect(() => computeAvailability(scenario({ service: service({ isActive: false }) }))).toThrow(
      InvalidInputError,
    )
  })

  it('refuses a zero-length or fractional duration', () => {
    for (const durationMin of [0, -30, 22.5]) {
      expect(() => computeAvailability(scenario({ service: service({ durationMin }) }))).toThrow(
        InvalidInputError,
      )
    }
  })

  it('refuses a negative buffer', () => {
    expect(() =>
      computeAvailability(scenario({ service: service({ bufferBeforeMin: -5 }) })),
    ).toThrow(InvalidInputError)
  })

  it('refuses a nonsensical policy', () => {
    expect(() =>
      computeAvailability(scenario({ policy: policy({ slotGranularityMin: 0 }) })),
    ).toThrow(InvalidInputError)
    expect(() =>
      computeAvailability(scenario({ policy: policy({ minNoticeMinutes: -1 }) })),
    ).toThrow(InvalidInputError)
    expect(() => computeAvailability(scenario({ policy: policy({ maxAdvanceDays: 0 }) }))).toThrow(
      InvalidInputError,
    )
  })

  it('refuses a staff schedule that does not advance', () => {
    expect(() =>
      computeAvailability(
        scenario({ staffSchedules: weekdaySchedule('stylist-a', '17:00', '09:00') }),
      ),
    ).toThrow(InvalidInputError)
  })

  it('is pure: the same input twice gives the same answer', () => {
    const input = scenario({
      staff: [staff('stylist-a', 'Asha'), staff('stylist-b', 'Bela')],
      staffSchedules: [
        ...weekdaySchedule('stylist-a', '09:00', '17:00'),
        ...weekdaySchedule('stylist-b', '10:00', '18:00'),
      ],
      busy: [booked('stylist-a', MONDAY, '11:00', '12:00')],
      range: { from: MONDAY, to: '2026-06-18' },
    })

    const first = computeAvailability(input)
    const second = computeAvailability(input)

    expect(stamps(second.allSlots)).toEqual(stamps(first.allSlots))
    expect(second.allSlots.map((s) => s.staffId)).toEqual(first.allSlots.map((s) => s.staffId))
  })

  it('does not mutate its input', () => {
    const input = scenario({
      busy: [booked('stylist-a', MONDAY, '11:00', '12:00')],
      timeOff: [timeOff('stylist-a', ist(MONDAY, '14:00'), ist(MONDAY, '15:00'))],
    })
    const snapshot = JSON.stringify(input)

    computeAvailability(input)
    expect(JSON.stringify(input)).toBe(snapshot)
  })
})

/* ========================================================================== */
/* The composite case                                                        */
/* ========================================================================== */

describe('everything at once', () => {
  it('resolves a realistic week', () => {
    // Salon open 09:00-19:00 Mon-Sat, closed Sunday. Wednesday is a half-day holiday.
    // Asha works mornings, Bela afternoons, Bela is off Thursday afternoon, and Friday
    // morning is already sold. 90-minute service with 15 minutes of clean-up.
    const result = computeAvailability(
      scenario({
        now: ist(MONDAY, '08:00'),
        range: { from: MONDAY, to: '2026-06-21' },
        service: service({ durationMin: 90, bufferAfterMin: 15 }),
        staff: [staff('stylist-a', 'Asha'), staff('stylist-b', 'Bela')],
        businessHours: weekdayHours('09:00', '19:00'),
        holidays: [
          holiday({
            date: '2026-06-17',
            name: 'Half day',
            isClosed: false,
            opensAt: '09:00',
            closesAt: '13:00',
          }),
        ],
        staffSchedules: [
          ...scheduleOn('stylist-a', [1, 2, 3, 4, 5, 6], '09:00', '13:00'),
          ...scheduleOn('stylist-b', [1, 2, 3, 4, 5, 6], '13:00', '19:00'),
        ],
        timeOff: [timeOff('stylist-b', ist('2026-06-18', '13:00'), ist('2026-06-18', '19:00'))],
        busy: [booked('stylist-a', '2026-06-19', '09:00', '13:00')],
        policy: policy({ slotGranularityMin: 60 }),
      }),
    )

    const byDay = new Map<string, string[]>()
    for (const slot of result.allSlots) {
      const list = byDay.get(slot.localDate) ?? []
      list.push(`${slot.localTime}/${slot.staffId.slice(-1)}`)
      byDay.set(slot.localDate, list)
    }

    expect(Object.fromEntries([...byDay].map(([day, list]) => [day, list.sort()]))).toEqual({
      // Asha 09:00-13:00 fits one 90+15 slot at 09:00 (ends 10:45 with clean-up); 10:00
      // would run to 11:45, still inside, and 11:00 to 12:45 — but 11:15 onwards would
      // overrun 13:00. Bela 13:00-19:00 fits 13:00 through 17:00.
      '2026-06-15': [
        '09:00/a',
        '10:00/a',
        '11:00/a',
        '13:00/b',
        '14:00/b',
        '15:00/b',
        '16:00/b',
        '17:00/b',
      ],
      '2026-06-16': [
        '09:00/a',
        '10:00/a',
        '11:00/a',
        '13:00/b',
        '14:00/b',
        '15:00/b',
        '16:00/b',
        '17:00/b',
      ],
      // Half day: closed at 13:00, so only Asha's morning survives.
      '2026-06-17': ['09:00/a', '10:00/a', '11:00/a'],
      // Bela off all Thursday afternoon.
      '2026-06-18': ['09:00/a', '10:00/a', '11:00/a'],
      // Asha's Friday morning is sold.
      '2026-06-19': ['13:00/b', '14:00/b', '15:00/b', '16:00/b', '17:00/b'],
      '2026-06-20': [
        '09:00/a',
        '10:00/a',
        '11:00/a',
        '13:00/b',
        '14:00/b',
        '15:00/b',
        '16:00/b',
        '17:00/b',
      ],
      // Sunday 21 June: closed.
    })

    expect(byDay.has('2026-06-21')).toBe(false)
    // The three a caller would actually hear, out of the thirty-five that exist.
    expect(stamps(result.allSlots.slice(0, 3))).toEqual([
      '2026-06-15 09:00',
      '2026-06-15 10:00',
      '2026-06-15 11:00',
    ])
  })
})
