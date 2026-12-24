/**
 * How the agent says a time, a duration and a price.
 *
 * Voice-first: everything here exists because a caller hears it. `15:30` and
 * `2026-08-25T15:30:00+05:30` are both correct and both unsayable, and a receptionist
 * that reads out a timestamp is a receptionist nobody uses twice.
 */

import { describe, expect, it } from 'vitest'
import {
  formatMoney,
  isoWithOffset,
  money,
  spokenClock,
  spokenDateTime,
  spokenDuration,
  spokenWindow,
  weekdayNameOfDate,
} from '../src/format'

const IST = 'Asia/Kolkata'
const MONDAY_9AM = new Date('2026-08-24T09:00:00+05:30')

describe('isoWithOffset', () => {
  it('renders an instant in the business timezone, offset included', () => {
    expect(isoWithOffset(IST, MONDAY_9AM)).toBe('2026-08-24T09:00:00+05:30')
  })

  it('is the same instant, not a shifted one', () => {
    expect(Date.parse(isoWithOffset(IST, MONDAY_9AM))).toBe(MONDAY_9AM.getTime())
  })
})

describe('spokenClock', () => {
  it('drops the minutes on the hour', () => {
    expect(spokenClock('06:00')).toBe('6 in the morning')
    expect(spokenClock('18:00')).toBe('6 in the evening')
  })

  it('keeps them otherwise', () => {
    expect(spokenClock('15:30')).toBe('3:30 in the afternoon')
  })

  it('says noon and midnight as twelve', () => {
    expect(spokenClock('12:00')).toBe('12 in the afternoon')
    expect(spokenClock('00:30')).toBe('12:30 in the morning')
  })
})

describe('spokenWindow', () => {
  it('is the short form used for opening hours', () => {
    expect(spokenWindow('06:00', '21:00')).toBe('6 AM to 9 PM')
    expect(spokenWindow('09:30', '13:00')).toBe('9:30 AM to 1 PM')
  })
})

describe('spokenDateTime', () => {
  it('says today and tomorrow when they apply', () => {
    expect(spokenDateTime(IST, new Date('2026-08-24T18:00:00+05:30'), MONDAY_9AM)).toBe(
      'today at 6 in the evening',
    )
    expect(spokenDateTime(IST, new Date('2026-08-25T07:00:00+05:30'), MONDAY_9AM)).toBe(
      'tomorrow at 7 in the morning',
    )
  })

  it('names the day otherwise', () => {
    expect(spokenDateTime(IST, new Date('2026-08-28T17:00:00+05:30'), MONDAY_9AM)).toBe(
      'Friday the 28th of August at 5 in the evening',
    )
  })

  it('renders in the business timezone, not the server one', () => {
    // 20:00 UTC is half past one the next morning in Guwahati.
    expect(spokenDateTime(IST, new Date('2026-08-24T20:00:00Z'), MONDAY_9AM)).toBe(
      'tomorrow at 1:30 in the morning',
    )
  })
})

describe('weekdayNameOfDate', () => {
  it('names a plain calendar date', () => {
    expect(weekdayNameOfDate('2026-08-24')).toBe('Monday')
  })
})

describe('spokenDuration', () => {
  it('reads durations the way a person says them', () => {
    expect(spokenDuration(45)).toBe('about 45 minutes')
    expect(spokenDuration(60)).toBe('about an hour')
    expect(spokenDuration(90)).toBe('about an hour and a half')
    expect(spokenDuration(120)).toBe('about 2 hours')
    expect(spokenDuration(75)).toBe('about an hour and 15 minutes')
  })
})

describe('money', () => {
  it('formats integer minor units without inventing paise', () => {
    expect(formatMoney(120_000, 'INR')).toBe('₹1,200')
  })

  it('shows paise only when there are any', () => {
    expect(formatMoney(120_050, 'INR')).toBe('₹1,200.50')
  })

  it('carries the raw minor units alongside the spoken form', () => {
    expect(money(120_000, 'INR')).toEqual({
      amount_minor: 120_000,
      currency: 'INR',
      formatted: '₹1,200',
    })
  })

  it('survives a currency code Intl does not know', () => {
    expect(formatMoney(5_000, 'XYZ')).toContain('50')
  })
})
