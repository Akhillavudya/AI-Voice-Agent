/**
 * `check_availability` end to end — the loads, the scan, and the holds together.
 *
 * The pure algorithm is exercised exhaustively in `availability.test.ts`. What is
 * asserted here is only what the wiring adds: that the three times offered are the three
 * times actually reserved, that a caller who asks twice is not blocked by their own
 * reservations, and that an expired hold stops suppressing a slot.
 */

import { describe, expect, it } from 'vitest'
import { checkAvailability } from '../src/check-availability'
import { bookAppointment } from '../src/booking'
import { HOLD_TTL_MS, sweepExpired } from '../src/holds'
import type { Result } from '../src/result'
import {
  FakeAppointmentRepository,
  FakeAuditRepository,
  FakeBusinessRepository,
  FakeCustomerRepository,
  FakeHoldRepository,
  FakeScheduleRepository,
  counterTokens,
  fakeUnitOfWork,
  mutableClock,
} from './fakes'
import { IST, MONDAY, booked, ist, service, staff, weekdayHours, weekdaySchedule } from './fixtures'

const BUSINESS = 'biz-1'
const CALL = 'call-1'
const SERVICE = 'svc-haircut'
const PHONE = '+919876543210'

function expectOk<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.code}: ${result.message}`)
  return result.data
}
function expectErr<T>(result: Result<T>): Extract<Result<T>, { ok: false }> {
  if (result.ok) throw new Error('expected a failure, got ok')
  return result
}

function harness(now = ist(MONDAY, '08:00')) {
  const clock = mutableClock(now)
  const businesses = new FakeBusinessRepository()
  const schedule = new FakeScheduleRepository()
  const holds = new FakeHoldRepository()
  const appointments = new FakeAppointmentRepository()
  const customers = new FakeCustomerRepository()
  const audit = new FakeAuditRepository()
  const unitOfWork = fakeUnitOfWork()
  const tokens = counterTokens()

  businesses.rows = [
    {
      businessId: BUSINESS,
      name: 'Luxe Salon',
      timeZone: IST,
      currency: 'INR',
      locale: 'en-IN',
      policy: { slotGranularityMin: 15, minNoticeMinutes: 60, maxAdvanceDays: 60 },
    },
  ]

  const stylists = [staff('stylist-a', 'Asha'), staff('stylist-b', 'Bela')]
  schedule.data = {
    services: [service({ id: SERVICE })],
    staffByService: { [SERVICE]: stylists },
    businessHours: weekdayHours('09:00', '17:00'),
    holidays: [],
    staffSchedules: [
      ...weekdaySchedule('stylist-a', '09:00', '17:00'),
      ...weekdaySchedule('stylist-b', '09:00', '17:00'),
    ],
    timeOff: [],
    busy: [],
  }
  // Live holds must come back from listBusy, or the two-phase pattern does nothing.
  schedule.holdSource = holds

  return { clock, businesses, schedule, holds, appointments, customers, audit, unitOfWork, tokens }
}

describe('checkAvailability', () => {
  it('offers three times, each with a hold token', async () => {
    const h = harness()
    const data = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )

    // Spread, not consecutive: three overlapping 60-minute slots could not all be held
    // (`slot_holds_no_overlap`), and "nine, nine fifteen, or nine thirty" is not a
    // choice a caller can answer.
    expect(data.slots.map((slot) => slot.localTime)).toEqual(['09:00', '10:00', '11:00'])
    expect(data.timeZone).toBe(IST)
    expect(new Set(data.slots.map((slot) => slot.holdToken)).size).toBe(3)
  })

  it('reserves exactly the times it speaks', async () => {
    // The whole point of the two-phase pattern. A time offered but not reserved is a
    // promise the product cannot keep four seconds later.
    const h = harness()
    const data = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )

    const reserved = h.holds.rows.map((row) => row.startsAt.getTime()).sort()
    const offered = data.slots.map((slot) => slot.startsAt.getTime()).sort()
    expect(reserved).toEqual(offered)
    for (const row of h.holds.rows) {
      expect(row.callId).toBe(CALL)
      expect(row.serviceId).toBe(SERVICE)
      expect(row.expiresAt.getTime() - h.clock.now().getTime()).toBe(HOLD_TTL_MS)
    }
  })

  it('does not offer a time another caller is already holding', async () => {
    const h = harness()
    // Another call has both stylists tied up until 10:15.
    for (const staffId of ['stylist-a', 'stylist-b']) {
      await h.holds.insert(BUSINESS, {
        staffId,
        serviceId: SERVICE,
        callId: 'call-other',
        token: `other-${staffId}`,
        startsAt: ist(MONDAY, '09:00'),
        endsAt: ist(MONDAY, '10:15'),
        expiresAt: new Date(h.clock.now().getTime() + HOLD_TTL_MS),
      })
    }

    const data = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )
    expect(data.slots.map((slot) => slot.localTime)).toEqual(['10:15', '11:15', '12:15'])
  })

  it('reproduces the lingering-hold window MASTER-PLAN 4.3 warns about', async () => {
    // The most subtle interaction in the whole design, asserted end to end.
    //
    // `expires_at > now()` cannot go in the exclusion constraint, because a constraint
    // predicate must be IMMUTABLE and `now()` is only STABLE. So between a hold expiring
    // and the sweeper reaching it — up to about 60 seconds — the dead row still occupies
    // the constraint.
    //
    // 4.3's claim is that this costs a *hold*, never a *booking*: the availability query
    // filters on expiry, so the slot is genuinely free, but nobody can reserve it until
    // the row is gone. That is precisely what happens here, and it is worth having a test
    // that says so rather than a comment.
    const h = harness()
    for (const staffId of ['stylist-a', 'stylist-b']) {
      await h.holds.insert(BUSINESS, {
        staffId,
        serviceId: SERVICE,
        callId: 'call-abandoned',
        token: `stale-${staffId}`,
        startsAt: ist(MONDAY, '09:00'),
        endsAt: ist(MONDAY, '10:00'),
        expiresAt: new Date(h.clock.now().getTime() + HOLD_TTL_MS),
      })
    }
    h.clock.advance(HOLD_TTL_MS + 1)

    const lingering = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )
    // The dead rows are still there — nothing has swept them.
    expect(h.holds.rows.some((row) => row.token.startsWith('stale-'))).toBe(true)
    // 09:15 is free as far as the caller's *availability* is concerned, but it cannot be
    // held, so it is not spoken. The caller hears the next reservable time instead.
    expect(lingering.slots[0]?.localTime).toBe('10:15')

    // Sweep, ask again, and the earlier time comes back — the window has closed.
    expect(await sweepExpired(h, { businessId: BUSINESS })).toBe(2)
    const swept = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )
    expect(swept.slots[0]?.localTime).toBe('09:15')
  })

  it('does not let a caller compete with their own earlier reservations', async () => {
    // "None of those work, what else have you got?" The first three times are still held
    // by this very call. Without releasing them first, the second answer drifts an hour
    // later than it should.
    const h = harness()
    const first = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )
    const second = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )

    expect(second.slots.map((slot) => slot.localTime)).toEqual(['09:00', '10:00', '11:00'])
    // Fresh tokens, and the old ones are gone rather than accumulating.
    expect(second.slots[0]?.holdToken).not.toBe(first.slots[0]?.holdToken)
    expect(h.holds.rows).toHaveLength(3)
  })

  it('does not release another call’s holds when it releases its own', async () => {
    const h = harness()
    await h.holds.insert(BUSINESS, {
      staffId: 'stylist-a',
      serviceId: SERVICE,
      callId: 'call-other',
      token: 'other-1',
      startsAt: ist(MONDAY, '14:00'),
      endsAt: ist(MONDAY, '15:00'),
      expiresAt: new Date(h.clock.now().getTime() + HOLD_TTL_MS),
    })

    await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL })
    await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL })

    expect(h.holds.rows.filter((row) => row.callId === 'call-other')).toHaveLength(1)
  })

  it('offers only what it managed to reserve', async () => {
    // A slot whose hold lost a race in the milliseconds since the scan is a slot another
    // caller is already being offered. Speaking it would promise what we cannot deliver.
    const h = harness()
    h.holds.conflictOnNextInserts = 1

    const data = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )
    expect(data.slots).toHaveLength(2)
    expect(data.slots.map((slot) => slot.holdToken)).toHaveLength(2)
  })

  it('hands a token that books the exact time that was offered', async () => {
    const h = harness()
    const data = expectOk(
      await checkAvailability(h, BUSINESS, {
        serviceId: SERVICE,
        from: MONDAY,
        callId: CALL,
        preference: { partOfDay: 'afternoon' },
      }),
    )
    const chosen = data.slots[0]

    const booking = expectOk(
      await bookAppointment(h, BUSINESS, {
        holdToken: chosen?.holdToken as string,
        customerPhone: PHONE,
        customerName: 'Priya',
        callId: CALL,
        confirmedByCaller: true,
      }),
    )

    expect(booking.appointment.startsAt).toEqual(chosen?.startsAt)
    expect(booking.appointment.staffId).toBe(chosen?.staffId)
    // And the two siblings were released, not left blocking the calendar.
    expect(h.holds.rows).toHaveLength(1)
  })

  it('defaults the range to today in the business timezone', async () => {
    // 20:00 UTC is already the next morning in Kolkata. "Today" must mean the salon's
    // today, not the server's.
    const h = harness(new Date('2026-06-14T20:00:00Z'))
    const data = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, callId: CALL }),
    )
    expect(data.slots[0]?.localDate).toBe(MONDAY)
  })

  it('reports why it found nothing without holding anything', async () => {
    const h = harness()
    h.schedule.data.busy = [
      booked('stylist-a', MONDAY, '09:00', '17:00'),
      booked('stylist-b', MONDAY, '09:00', '17:00'),
    ]

    const data = expectOk(
      await checkAvailability(h, BUSINESS, { serviceId: SERVICE, from: MONDAY, callId: CALL }),
    )
    expect(data.slots).toEqual([])
    expect(data.reason).toBe('fully_booked')
    expect(h.holds.rows).toEqual([])
  })

  it('returns NOT_FOUND for an unknown service', async () => {
    const h = harness()
    expect(
      expectErr(await checkAvailability(h, BUSINESS, { serviceId: 'svc-nope', callId: CALL })).code,
    ).toBe('NOT_FOUND')
  })

  it("returns NOT_FOUND for another tenant's business", async () => {
    const h = harness()
    expect(
      expectErr(await checkAvailability(h, 'biz-2', { serviceId: SERVICE, callId: CALL })).code,
    ).toBe('NOT_FOUND')
  })

  it('returns SERVICE_UNAVAILABLE when nobody can perform the service', async () => {
    const h = harness()
    h.schedule.data.staffByService = { [SERVICE]: [] }
    expect(
      expectErr(await checkAvailability(h, BUSINESS, { serviceId: SERVICE, callId: CALL })).code,
    ).toBe('SERVICE_UNAVAILABLE')
  })

  it('holds nothing for a dashboard lookup with no call', async () => {
    const h = harness()
    const data = expectOk(
      await checkAvailability(h, BUSINESS, {
        serviceId: SERVICE,
        from: MONDAY,
        callId: null,
        limit: 5,
      }),
    )
    expect(data.slots).toHaveLength(5)
    expect(h.holds.rows.every((row) => row.callId === null)).toBe(true)
  })
})
