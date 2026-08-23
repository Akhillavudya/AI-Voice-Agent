/**
 * book / reschedule / cancel — MASTER-PLAN 5.4.
 *
 * The assertions that matter here are about what happens when things go wrong: a hold
 * that expired while the caller was talking, a slot someone took from the dashboard
 * mid-call, a model that calls `book_appointment` twice with the same token.
 */

import { describe, expect, it } from 'vitest'
import { bookAppointment, cancelAppointment, rescheduleAppointment } from '../src/booking'
import { HOLD_TTL_MS, createHolds } from '../src/holds'
import type { Result } from '../src/result'
import {
  FakeAppointmentRepository,
  FakeAuditRepository,
  FakeCustomerRepository,
  FakeHoldRepository,
  counterTokens,
  fakeUnitOfWork,
  mutableClock,
  type MutableClock,
} from './fakes'
import { ist } from './fixtures'

const BUSINESS = 'biz-1'
const OTHER_BUSINESS = 'biz-2'
const CALL = 'call-1'
const PHONE = '+919876543210'

function harness(now = '2026-06-15T09:00:00.000Z') {
  const clock: MutableClock = mutableClock(now)
  const holds = new FakeHoldRepository()
  const appointments = new FakeAppointmentRepository()
  const customers = new FakeCustomerRepository()
  const audit = new FakeAuditRepository()
  const unitOfWork = fakeUnitOfWork()
  const tokens = counterTokens()

  const deps = { clock, holds, appointments, customers, audit, unitOfWork }

  async function hold(
    from: string,
    to: string,
    options: { staffId?: string; serviceId?: string; callId?: string | null } = {},
  ) {
    const created = await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: options.serviceId ?? 'svc-1',
      callId: options.callId === undefined ? CALL : options.callId,
      slots: [
        {
          staffId: options.staffId ?? 'stylist-a',
          startsAt: ist('2026-06-15', from),
          endsAt: ist('2026-06-15', to),
        },
      ],
    })
    return created.holds[0]?.token as string
  }

  return { ...deps, tokens, hold }
}

function expectErr<T>(result: Result<T>): Extract<Result<T>, { ok: false }> {
  if (result.ok) throw new Error('expected a failure, got ok')
  return result
}

function expectOk<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.code}: ${result.message}`)
  return result.data
}

/* ========================================================================== */

describe('bookAppointment', () => {
  it('books the held slot and creates the customer', async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00')

    const data = expectOk(
      await bookAppointment(h, BUSINESS, {
        holdToken: token,
        customerPhone: PHONE,
        customerName: 'Priya',
        callId: CALL,
        confirmedByCaller: true,
      }),
    )

    expect(data.customerCreated).toBe(true)
    expect(data.appointment).toMatchObject({
      businessId: BUSINESS,
      staffId: 'stylist-a',
      serviceId: 'svc-1',
      status: 'scheduled',
      source: 'ai_call',
      callId: CALL,
    })
    expect(data.appointment.startsAt).toEqual(ist('2026-06-15', '15:00'))
    expect(h.customers.rows[0]?.name).toBe('Priya')
  })

  it('runs in one transaction', async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00')

    const before = h.unitOfWork.opened()
    await bookAppointment(h, BUSINESS, {
      holdToken: token,
      customerPhone: PHONE,
      confirmedByCaller: true,
      callId: CALL,
    })
    expect(h.unitOfWork.opened()).toBe(before + 1)
  })

  it('consumes the hold and releases the call’s others', async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00')
    await h.hold('16:00', '17:00')
    await h.hold('17:00', '18:00')

    await bookAppointment(h, BUSINESS, {
      holdToken: token,
      customerPhone: PHONE,
      confirmedByCaller: true,
      callId: CALL,
    })

    expect(h.holds.rows).toHaveLength(1)
    expect(h.holds.rows[0]?.token).toBe(token)
    expect(h.holds.rows[0]?.consumedAt).not.toBeNull()
  })

  it('writes an audit log', async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00')
    const data = expectOk(
      await bookAppointment(h, BUSINESS, {
        holdToken: token,
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: CALL,
      }),
    )

    const entry = h.audit.entries.at(-1)
    expect(entry?.businessId).toBe(BUSINESS)
    expect(entry?.entry).toMatchObject({
      action: 'appointment.booked',
      entity: 'appointment',
      entityId: data.appointment.id,
      // NULL actor: the AI booked it, not a person.
      actorUserId: null,
    })
    expect(entry?.entry.after).toMatchObject({ status: 'scheduled', staffId: 'stylist-a' })
  })

  it('reuses an existing customer rather than creating a duplicate', async () => {
    const h = harness()
    await h.customers.insert(BUSINESS, { phone: PHONE, name: 'Priya' })

    const data = expectOk(
      await bookAppointment(h, BUSINESS, {
        holdToken: await h.hold('15:00', '16:00'),
        customerPhone: PHONE,
        customerName: 'Priya',
        confirmedByCaller: true,
        callId: CALL,
      }),
    )

    expect(data.customerCreated).toBe(false)
    expect(h.customers.rows).toHaveLength(1)
  })

  it('fills in a missing name but never overwrites one on file', async () => {
    // A speech transcript is not authoritative enough to replace a real record.
    const h = harness()
    await h.customers.insert(BUSINESS, { phone: PHONE, name: null })

    await bookAppointment(h, BUSINESS, {
      holdToken: await h.hold('15:00', '16:00'),
      customerPhone: PHONE,
      customerName: 'Priya',
      confirmedByCaller: true,
      callId: CALL,
    })
    expect(h.customers.rows[0]?.name).toBe('Priya')

    await bookAppointment(h, BUSINESS, {
      holdToken: await h.hold('16:00', '17:00'),
      customerPhone: PHONE,
      customerName: 'Riya',
      confirmedByCaller: true,
      callId: CALL,
    })
    expect(h.customers.rows[0]?.name).toBe('Priya')
  })

  /* ---------------------------------------------------------------------- */

  it('returns HOLD_EXPIRED when the hold lapsed while the caller was talking', async () => {
    // The required edge. check_availability offered the time, the caller thought about
    // it for two minutes, and by the time they said yes the reservation had gone.
    const h = harness()
    const token = await h.hold('15:00', '16:00')
    h.clock.advance(HOLD_TTL_MS + 1)

    const failure = expectErr(
      await bookAppointment(h, BUSINESS, {
        holdToken: token,
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: CALL,
      }),
    )

    expect(failure.code).toBe('HOLD_EXPIRED')
    expect(failure.retryable).toBe(false)
    // Nothing was written. Not a customer, not an appointment, not an audit row.
    expect(h.appointments.rows).toEqual([])
    expect(h.customers.rows).toEqual([])
    expect(h.audit.entries).toEqual([])
  })

  it('books successfully one millisecond before the hold lapses', async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00')
    h.clock.advance(HOLD_TTL_MS - 1)

    expect(
      (
        await bookAppointment(h, BUSINESS, {
          holdToken: token,
          customerPhone: PHONE,
          confirmedByCaller: true,
          callId: CALL,
        })
      ).ok,
    ).toBe(true)
  })

  it('returns SLOT_TAKEN when the exclusion constraint fires', async () => {
    // Someone booked it from the dashboard while the caller was still talking. The hold
    // protected us from another *hold*, not from that (MASTER-PLAN 4.3, last paragraph).
    const h = harness()
    const token = await h.hold('15:00', '16:00')
    h.appointments.conflictOnNextWrites = 1

    const failure = expectErr(
      await bookAppointment(h, BUSINESS, {
        holdToken: token,
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: CALL,
      }),
    )

    expect(failure).toMatchObject({
      code: 'SLOT_TAKEN',
      // Not retryable on purpose: retrying the same slot fails identically. The agent's
      // instruction is to call check_availability again (MASTER-PLAN 5.4 step 5).
      retryable: false,
    })
    expect(failure.message).toBe('That time was just booked.')
    expect(h.appointments.rows).toEqual([])
  })

  it('returns SLOT_TAKEN for a real overlap rather than double-booking', async () => {
    const h = harness()
    await bookAppointment(h, BUSINESS, {
      holdToken: await h.hold('15:00', '16:00'),
      customerPhone: PHONE,
      confirmedByCaller: true,
      callId: CALL,
    })

    // A second hold on an overlapping range should not have been possible, so reach
    // past createHolds the way a dashboard booking would.
    const clash = await h.holds.insert(BUSINESS, {
      staffId: 'stylist-a',
      serviceId: 'svc-1',
      callId: 'call-2',
      token: 'tok-clash',
      startsAt: ist('2026-06-15', '15:30'),
      endsAt: ist('2026-06-15', '16:30'),
      expiresAt: new Date(h.clock.now().getTime() + HOLD_TTL_MS),
    })

    const failure = expectErr(
      await bookAppointment(h, BUSINESS, {
        holdToken: clash.token,
        customerPhone: '+919000000001',
        confirmedByCaller: true,
        callId: 'call-2',
      }),
    )

    expect(failure.code).toBe('SLOT_TAKEN')
    expect(h.appointments.rows).toHaveLength(1)
  })

  it('rejects a replayed token instead of booking twice', async () => {
    // A model retry. The idempotency key in the executor is the first line of defence;
    // this is the second, and it is the one backed by a row lock.
    const h = harness()
    const token = await h.hold('15:00', '16:00')

    const first = await bookAppointment(h, BUSINESS, {
      holdToken: token,
      customerPhone: PHONE,
      confirmedByCaller: true,
      callId: CALL,
    })
    const second = await bookAppointment(h, BUSINESS, {
      holdToken: token,
      customerPhone: PHONE,
      confirmedByCaller: true,
      callId: CALL,
    })

    expect(first.ok).toBe(true)
    expect(expectErr(second).code).toBe('HOLD_CONSUMED')
    expect(h.appointments.rows).toHaveLength(1)
  })

  it("refuses another tenant's token as not-found", async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00')

    expect(
      expectErr(
        await bookAppointment(h, OTHER_BUSINESS, {
          holdToken: token,
          customerPhone: PHONE,
          confirmedByCaller: true,
          callId: CALL,
        }),
      ).code,
    ).toBe('HOLD_NOT_FOUND')
  })

  it("refuses another call's token", async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00', { callId: 'call-someone-else' })

    expect(
      expectErr(
        await bookAppointment(h, BUSINESS, {
          holdToken: token,
          customerPhone: PHONE,
          confirmedByCaller: true,
          callId: CALL,
        }),
      ).code,
    ).toBe('HOLD_MISMATCH')
  })

  it('accepts a dashboard hold with no call attached', async () => {
    const h = harness()
    const token = await h.hold('15:00', '16:00', { callId: null })

    const data = expectOk(
      await bookAppointment(h, BUSINESS, {
        holdToken: token,
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: null,
        source: 'dashboard',
      }),
    )
    expect(data.appointment.source).toBe('dashboard')
  })
})

/* ========================================================================== */

describe('rescheduleAppointment', () => {
  async function booked(h: ReturnType<typeof harness>, from = '15:00', to = '16:00') {
    return expectOk(
      await bookAppointment(h, BUSINESS, {
        holdToken: await h.hold(from, to),
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: CALL,
      }),
    ).appointment
  }

  it('moves the appointment onto the new hold', async () => {
    const h = harness()
    const appointment = await booked(h)
    const token = await h.hold('11:00', '12:00')

    const data = expectOk(
      await rescheduleAppointment(h, BUSINESS, {
        appointmentId: appointment.id,
        holdToken: token,
        callId: CALL,
        confirmedByCaller: true,
      }),
    )

    // Same row: the id in the caller's confirmation SMS stays valid.
    expect(data.appointment.id).toBe(appointment.id)
    expect(data.appointment.startsAt).toEqual(ist('2026-06-15', '11:00'))
    expect(data.previous.startsAt).toEqual(ist('2026-06-15', '15:00'))
    expect(h.appointments.rows).toHaveLength(1)
  })

  it('lets an appointment move onto a slot that overlaps its own old one', async () => {
    // Moving forward by half an hour must not conflict with itself. This is why
    // reschedule updates rather than cancel-and-recreate.
    const h = harness()
    const appointment = await booked(h)
    await h.holds.deleteForCall(BUSINESS, CALL)

    const token = await h.hold('15:30', '16:30')
    const data = expectOk(
      await rescheduleAppointment(h, BUSINESS, {
        appointmentId: appointment.id,
        holdToken: token,
        callId: CALL,
        confirmedByCaller: true,
      }),
    )
    expect(data.appointment.startsAt).toEqual(ist('2026-06-15', '15:30'))
  })

  it('writes a before and an after to the audit log', async () => {
    const h = harness()
    const appointment = await booked(h)
    await rescheduleAppointment(h, BUSINESS, {
      appointmentId: appointment.id,
      holdToken: await h.hold('11:00', '12:00'),
      callId: CALL,
      confirmedByCaller: true,
    })

    const entry = h.audit.entries.at(-1)?.entry
    expect(entry?.action).toBe('appointment.rescheduled')
    expect(entry?.before).toMatchObject({ startsAt: ist('2026-06-15', '15:00').toISOString() })
    expect(entry?.after).toMatchObject({ startsAt: ist('2026-06-15', '11:00').toISOString() })
  })

  it('returns NOT_FOUND for an unknown appointment', async () => {
    const h = harness()
    expect(
      expectErr(
        await rescheduleAppointment(h, BUSINESS, {
          appointmentId: 'appt-nope',
          holdToken: await h.hold('11:00', '12:00'),
          callId: CALL,
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('NOT_FOUND')
  })

  it("returns NOT_FOUND for another tenant's appointment, never FORBIDDEN", async () => {
    const h = harness()
    const appointment = await booked(h)

    const failure = expectErr(
      await rescheduleAppointment(h, OTHER_BUSINESS, {
        appointmentId: appointment.id,
        holdToken: 'irrelevant',
        callId: CALL,
        confirmedByCaller: true,
      }),
    )
    expect(failure.code).toBe('NOT_FOUND')
    expect(failure.message).toBe('appointment not found')
  })

  it('returns HOLD_EXPIRED and leaves the original time alone', async () => {
    const h = harness()
    const appointment = await booked(h)
    const token = await h.hold('11:00', '12:00')
    h.clock.advance(HOLD_TTL_MS + 1)

    expect(
      expectErr(
        await rescheduleAppointment(h, BUSINESS, {
          appointmentId: appointment.id,
          holdToken: token,
          callId: CALL,
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('HOLD_EXPIRED')
    expect(h.appointments.rows[0]?.startsAt).toEqual(ist('2026-06-15', '15:00'))
  })

  it('returns SLOT_TAKEN when the move loses the race', async () => {
    const h = harness()
    const appointment = await booked(h)
    const token = await h.hold('11:00', '12:00')
    h.appointments.conflictOnNextWrites = 1

    expect(
      expectErr(
        await rescheduleAppointment(h, BUSINESS, {
          appointmentId: appointment.id,
          holdToken: token,
          callId: CALL,
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('SLOT_TAKEN')
    expect(h.appointments.rows[0]?.startsAt).toEqual(ist('2026-06-15', '15:00'))
  })

  it('refuses to move a cancelled appointment', async () => {
    const h = harness()
    const appointment = await booked(h)
    await cancelAppointment(h, BUSINESS, { appointmentId: appointment.id, confirmedByCaller: true })

    expect(
      expectErr(
        await rescheduleAppointment(h, BUSINESS, {
          appointmentId: appointment.id,
          holdToken: await h.hold('11:00', '12:00'),
          callId: CALL,
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('ALREADY_CANCELLED')
  })

  it('refuses to move a completed appointment', async () => {
    const h = harness()
    const appointment = await booked(h)
    h.appointments.setStatus(BUSINESS, appointment.id, 'completed')

    expect(
      expectErr(
        await rescheduleAppointment(h, BUSINESS, {
          appointmentId: appointment.id,
          holdToken: await h.hold('11:00', '12:00'),
          callId: CALL,
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('NOT_CANCELLABLE')
  })
})

/* ========================================================================== */

describe('cancelAppointment', () => {
  async function booked(h: ReturnType<typeof harness>) {
    return expectOk(
      await bookAppointment(h, BUSINESS, {
        holdToken: await h.hold('15:00', '16:00'),
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: CALL,
      }),
    ).appointment
  }

  it('cancels and stamps the reason', async () => {
    const h = harness()
    const appointment = await booked(h)

    const data = expectOk(
      await cancelAppointment(h, BUSINESS, {
        appointmentId: appointment.id,
        reason: 'Caller is unwell',
        confirmedByCaller: true,
      }),
    )

    expect(data.appointment.status).toBe('cancelled')
    expect(data.appointment.cancelledAt).toEqual(h.clock.now())
    expect(data.appointment.cancellationReason).toBe('Caller is unwell')
  })

  it('frees the slot for someone else immediately', async () => {
    // MASTER-PLAN 4.3: a cancelled row generates a NULL range, so the constraint stops
    // seeing it. The row survives for the dashboard; the time does not.
    const h = harness()
    const appointment = await booked(h)
    await cancelAppointment(h, BUSINESS, { appointmentId: appointment.id, confirmedByCaller: true })

    const second = await bookAppointment(h, BUSINESS, {
      holdToken: await h.hold('15:00', '16:00', { callId: 'call-2' }),
      customerPhone: '+919000000002',
      confirmedByCaller: true,
      callId: 'call-2',
    })

    expect(second.ok).toBe(true)
    expect(h.appointments.rows).toHaveLength(2)
  })

  it('writes an audit log', async () => {
    const h = harness()
    const appointment = await booked(h)
    await cancelAppointment(h, BUSINESS, { appointmentId: appointment.id, confirmedByCaller: true })

    const entry = h.audit.entries.at(-1)?.entry
    expect(entry?.action).toBe('appointment.cancelled')
    expect(entry?.before).toMatchObject({ status: 'scheduled' })
    expect(entry?.after).toMatchObject({ status: 'cancelled' })
  })

  it('reports a second cancellation rather than saying "done" again', async () => {
    // The agent must say "that was already cancelled". Reporting success would be a lie
    // the caller acts on.
    const h = harness()
    const appointment = await booked(h)
    await cancelAppointment(h, BUSINESS, { appointmentId: appointment.id, confirmedByCaller: true })

    const failure = expectErr(
      await cancelAppointment(h, BUSINESS, {
        appointmentId: appointment.id,
        confirmedByCaller: true,
      }),
    )
    expect(failure.code).toBe('ALREADY_CANCELLED')
    // And it did not write a second audit row.
    expect(h.audit.actions().filter((action) => action === 'appointment.cancelled')).toHaveLength(1)
  })

  it('refuses to cancel a completed appointment', async () => {
    const h = harness()
    const appointment = await booked(h)
    h.appointments.setStatus(BUSINESS, appointment.id, 'completed')

    expect(
      expectErr(
        await cancelAppointment(h, BUSINESS, {
          appointmentId: appointment.id,
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('NOT_CANCELLABLE')
  })

  it('returns NOT_FOUND for an unknown appointment', async () => {
    const h = harness()
    expect(
      expectErr(
        await cancelAppointment(h, BUSINESS, {
          appointmentId: 'appt-nope',
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('NOT_FOUND')
  })

  it("returns NOT_FOUND for another tenant's appointment", async () => {
    const h = harness()
    const appointment = await booked(h)
    expect(
      expectErr(
        await cancelAppointment(h, OTHER_BUSINESS, {
          appointmentId: appointment.id,
          confirmedByCaller: true,
        }),
      ).code,
    ).toBe('NOT_FOUND')
    expect(h.appointments.rows[0]?.status).toBe('scheduled')
  })
})

/* ========================================================================== */

describe('the error surface the model sees', () => {
  it('never leaks a stack trace, a table name, or a SQLSTATE', async () => {
    // MASTER-PLAN 5.5: "The model never sees a stack trace, a SQL error, a table name,
    // or an internal ID that is not an opaque token."
    const h = harness()
    const token = await h.hold('15:00', '16:00')
    h.appointments.conflictOnNextWrites = 1

    const failure = expectErr(
      await bookAppointment(h, BUSINESS, {
        holdToken: token,
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: CALL,
      }),
    )

    const serialised = JSON.stringify(failure)
    for (const leak of [
      '23P01',
      'appointments_no_overlap',
      'exclusion',
      'at Object.',
      'slot_holds',
    ]) {
      expect(serialised).not.toContain(leak)
    }
    expect(Object.keys(failure).sort()).toEqual(['code', 'message', 'ok', 'retryable'])
  })

  it('lets an unexpected error through instead of dressing it up as a polite failure', async () => {
    // A bug must fail a test loudly rather than be spoken calmly to a customer.
    const h = harness()
    const token = await h.hold('15:00', '16:00')
    h.appointments.insert = () => Promise.reject(new Error('connection reset'))

    await expect(
      bookAppointment(h, BUSINESS, {
        holdToken: token,
        customerPhone: PHONE,
        confirmedByCaller: true,
        callId: CALL,
      }),
    ).rejects.toThrow('connection reset')
  })
})
