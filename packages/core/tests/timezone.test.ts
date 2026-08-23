/**
 * The timezone primitives. Everything the availability algorithm believes about DST,
 * month ends, and leap days is decided here, so this suite is deliberately blunt about
 * the two cases that are actually hard.
 */

import { describe, expect, it } from 'vitest'
import {
  addLocalDays,
  clearOffsetCache,
  eachLocalDate,
  formatLocalTime,
  instantToWall,
  localDaysBetween,
  offsetAt,
  parseLocalTime,
  wallToInstant,
  wallToInstantMs,
  weekdayOf,
} from '../src/time/timezone'
import { InvalidLocalDateError, InvalidLocalTimeError, InvalidTimeZoneError } from '../src/errors'

const IST = 'Asia/Kolkata'
const NY = 'America/New_York'

const iso = (date: Date): string => date.toISOString()

describe('parseLocalTime', () => {
  it('reads HH:mm and HH:mm:ss as minutes past midnight', () => {
    expect(parseLocalTime('00:00')).toBe(0)
    expect(parseLocalTime('09:30')).toBe(570)
    expect(parseLocalTime('23:59')).toBe(1439)
    expect(parseLocalTime('17:00:00')).toBe(1020)
  })

  it("admits '24:00' as end of day", () => {
    // A business closing at midnight stores 24:00: a 00:00 would sort before its own
    // opens_at and the schema's CHECK (closes_at > opens_at) would reject the row.
    expect(parseLocalTime('24:00')).toBe(1440)
  })

  it('rejects anything else', () => {
    for (const bad of ['9:00', '24:01', '25:00', '09:60', '09:30:30', '', 'noon']) {
      expect(() => parseLocalTime(bad)).toThrow(InvalidLocalTimeError)
    }
  })
})

describe('formatLocalTime', () => {
  it('round-trips', () => {
    for (const time of ['00:00', '09:05', '13:45', '23:59']) {
      expect(formatLocalTime(parseLocalTime(time))).toBe(time)
    }
  })
})

describe('offsetAt', () => {
  it('reports India as a permanent +05:30 with no transitions', () => {
    expect(offsetAt(IST, Date.parse('2026-01-15T00:00:00Z'))).toBe(5.5 * 3_600_000)
    expect(offsetAt(IST, Date.parse('2026-07-15T00:00:00Z'))).toBe(5.5 * 3_600_000)
  })

  it('rejects a zone the runtime does not know', () => {
    expect(() => offsetAt('Mars/Olympus_Mons', Date.now())).toThrow(InvalidTimeZoneError)
  })

  it('returns the same answer with a cold cache', () => {
    const warm = offsetAt(NY, Date.parse('2026-07-04T16:00:00Z'))
    clearOffsetCache()
    expect(offsetAt(NY, Date.parse('2026-07-04T16:00:00Z'))).toBe(warm)
  })
})

describe('wallToInstant — India', () => {
  it('converts a wall clock to UTC', () => {
    expect(iso(wallToInstant(IST, '2026-06-15', '09:00'))).toBe('2026-06-15T03:30:00.000Z')
    expect(iso(wallToInstant(IST, '2026-06-15', '00:00'))).toBe('2026-06-14T18:30:00.000Z')
  })

  it("resolves '24:00' to the following local midnight", () => {
    expect(iso(wallToInstant(IST, '2026-06-15', '24:00'))).toBe('2026-06-15T18:30:00.000Z')
  })
})

describe('wallToInstant — DST', () => {
  // 2026-03-08: New York jumps 02:00 EST -> 03:00 EDT. 02:00-02:59 does not exist.
  // 2026-11-01: New York falls 02:00 EDT -> 01:00 EST. 01:00-01:59 happens twice.

  it('keeps a wall clock stable across a spring-forward boundary', () => {
    expect(iso(wallToInstant(NY, '2026-03-07', '09:00'))).toBe('2026-03-07T14:00:00.000Z')
    expect(iso(wallToInstant(NY, '2026-03-08', '09:00'))).toBe('2026-03-08T13:00:00.000Z')
    // Same wall clock, one hour less elapsed time between them. That is the whole point.
    const elapsed =
      wallToInstantMs(NY, '2026-03-08', 9 * 60) - wallToInstantMs(NY, '2026-03-07', 9 * 60)
    expect(elapsed).toBe(23 * 3_600_000)
  })

  it('keeps a wall clock stable across a fall-back boundary', () => {
    expect(iso(wallToInstant(NY, '2026-10-31', '09:00'))).toBe('2026-10-31T13:00:00.000Z')
    expect(iso(wallToInstant(NY, '2026-11-01', '09:00'))).toBe('2026-11-01T14:00:00.000Z')
    const elapsed =
      wallToInstantMs(NY, '2026-11-01', 9 * 60) - wallToInstantMs(NY, '2026-10-31', 9 * 60)
    expect(elapsed).toBe(25 * 3_600_000)
  })

  it('pushes a nonexistent wall clock forward by the size of the jump', () => {
    // 02:30 never happens on 2026-03-08. It resolves to 03:30 EDT — half an hour into
    // the day the clock actually has. date-fns-tz's own fromZonedTime resolves this
    // *backwards* to 01:30 EST, an hour before the business meant to open, which is the
    // reason src/time/timezone.ts does not call it directly.
    const resolved = wallToInstant(NY, '2026-03-08', '02:30')
    expect(iso(resolved)).toBe('2026-03-08T07:30:00.000Z')
    expect(instantToWall(NY, resolved.getTime()).time).toBe('03:30')

    expect(iso(wallToInstant(NY, '2026-03-08', '02:00'))).toBe('2026-03-08T07:00:00.000Z')
    expect(iso(wallToInstant(NY, '2026-03-08', '02:59'))).toBe('2026-03-08T07:59:00.000Z')
  })

  it('resolves an ambiguous wall clock to the first occurrence', () => {
    // 01:30 happens twice on 2026-11-01: once at 05:30Z (EDT) and again at 06:30Z (EST).
    // A window that opens at 01:00 opens at 01:00, not an hour later.
    expect(iso(wallToInstant(NY, '2026-11-01', '01:00'))).toBe('2026-11-01T05:00:00.000Z')
    expect(iso(wallToInstant(NY, '2026-11-01', '01:30'))).toBe('2026-11-01T05:30:00.000Z')
    // 02:00 is unambiguous again — it only happens after the clocks have gone back.
    expect(iso(wallToInstant(NY, '2026-11-01', '02:00'))).toBe('2026-11-01T07:00:00.000Z')
  })

  it('makes the repeated hour buyable rather than losing it', () => {
    // A window 01:00-03:00 local on fall-back day is three real hours long, because the
    // 01:00 hour happens twice. Resolving 01:00 to the *second* occurrence — which is
    // what fromZonedTime does — would silently sell two hours instead of three.
    const open = wallToInstantMs(NY, '2026-11-01', 60)
    const close = wallToInstantMs(NY, '2026-11-01', 180)
    expect(close - open).toBe(3 * 3_600_000)
  })

  it('makes the missing hour unbuyable', () => {
    // The mirror case: 01:00-04:00 on spring-forward day is two real hours.
    const open = wallToInstantMs(NY, '2026-03-08', 60)
    const close = wallToInstantMs(NY, '2026-03-08', 240)
    expect(close - open).toBe(2 * 3_600_000)
  })
})

describe('instantToWall', () => {
  it('reads an instant in the business timezone', () => {
    const wall = instantToWall(IST, Date.parse('2026-06-15T03:30:00Z'))
    expect(wall).toMatchObject({
      date: '2026-06-15',
      time: '09:00',
      weekday: 1,
      minutesFromMidnight: 540,
    })
  })

  it('reports the date the business is on, not the UTC date', () => {
    // 19:00 UTC on the 14th is already 00:30 on the 15th in Kolkata.
    expect(instantToWall(IST, Date.parse('2026-06-14T19:00:00Z')).date).toBe('2026-06-15')
    // And 02:00 UTC on the 15th is still the 15th, but only just.
    expect(instantToWall(IST, Date.parse('2026-06-15T02:00:00Z')).time).toBe('07:30')
  })

  it('round-trips every hour across both New York transitions', () => {
    for (const day of ['2026-03-08', '2026-11-01']) {
      for (let minute = 0; minute < 1_440; minute += 15) {
        const instant = wallToInstantMs(NY, day, minute)
        const wall = instantToWall(NY, instant)
        // The wall clock we get back is a real one, and it is never *before* what we
        // asked for — that is the guarantee wallToInstant makes.
        const back = wallToInstantMs(NY, wall.date, wall.minutesFromMidnight)
        expect(back).toBeLessThanOrEqual(instant)
      }
    }
  })
})

describe('calendar arithmetic', () => {
  it('crosses a month boundary', () => {
    expect(addLocalDays('2026-01-31', 1)).toBe('2026-02-01')
    expect(addLocalDays('2026-04-30', 1)).toBe('2026-05-01')
    expect(eachLocalDate('2026-01-30', '2026-02-02')).toEqual([
      '2026-01-30',
      '2026-01-31',
      '2026-02-01',
      '2026-02-02',
    ])
  })

  it('crosses a year boundary', () => {
    expect(addLocalDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(eachLocalDate('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ])
    expect(localDaysBetween('2026-12-28', '2027-01-03')).toBe(6)
  })

  it('handles leap and non-leap Februaries', () => {
    expect(addLocalDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addLocalDays('2028-02-29', 1)).toBe('2028-03-01')
    expect(addLocalDays('2026-02-28', 1)).toBe('2026-03-01')
    expect(localDaysBetween('2028-02-01', '2028-03-01')).toBe(29)
    expect(localDaysBetween('2026-02-01', '2026-03-01')).toBe(28)
  })

  it('advances by exactly one day across a DST transition', () => {
    // The reason eachLocalDate walks the calendar and not epoch milliseconds: adding
    // 24 hours to 2026-03-07 in New York lands at 23:00 on the 7th, not the 8th.
    expect(eachLocalDate('2026-03-06', '2026-03-10')).toHaveLength(5)
    expect(eachLocalDate('2026-10-30', '2026-11-03')).toHaveLength(5)
  })

  it('returns nothing when the range runs backwards', () => {
    expect(eachLocalDate('2026-06-15', '2026-06-14')).toEqual([])
    expect(localDaysBetween('2026-06-15', '2026-06-14')).toBe(-1)
  })

  it('computes weekdays with Sunday = 0', () => {
    expect(weekdayOf('2026-06-14')).toBe(0) // Sunday
    expect(weekdayOf('2026-06-15')).toBe(1) // Monday
    expect(weekdayOf('2026-06-20')).toBe(6) // Saturday
  })

  it('rejects a date that is not on the calendar', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-06-31', '26-06-15', '2026-6-15']) {
      expect(() => addLocalDays(bad, 1)).toThrow(InvalidLocalDateError)
    }
  })
})
