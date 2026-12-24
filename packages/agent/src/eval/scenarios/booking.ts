/**
 * Golden scenarios: the booking path, including the two that matter most — an injected
 * `SLOT_TAKEN` and an injected tool failure mid-booking.
 *
 * Every assertion here is about tool calls and world state. None of them is about how the
 * agent phrased anything, except where the phrasing itself is the defect (claiming a
 * booking that did not happen).
 */

import {
  assert,
  assertNoAppointments,
  onlyAppointment,
  scenario,
  scriptedCaller,
  type Scenario,
} from '../harness'
import type { World } from '../../testing/world'

/** Monday 24 Aug 2026 09:00 IST is `DEFAULT_NOW`; these are relative to it. */
const TOMORROW = '2026-08-25'
const THURSDAY = '2026-08-27'
const FRIDAY = '2026-08-28'
const GANDHI_JAYANTI = '2026-10-02'

const CALLER = '+919876543210'

const at = (date: string, time: string): Date => new Date(`${date}T${time}:00+05:30`)

/** An existing customer with a booking, for the reschedule and cancel scenarios. */
async function withExistingBooking(world: World): Promise<void> {
  const customer = await world.customers.insert(world.businessId, {
    phone: CALLER,
    name: 'Riya Das',
  })
  await world.appointments.insert(world.businessId, {
    customerId: customer.id,
    serviceId: world.serviceId('pt'),
    staffId: world.staffId('ritu'),
    startsAt: at(TOMORROW, '07:00'),
    endsAt: at(TOMORROW, '08:00'),
    source: 'ai_call',
  })
}

export const BOOKING_SCENARIOS: readonly Scenario[] = [
  scenario('book happy path', {
    tags: ['booking'],
    caller: scriptedCaller(
      'You want a personal training session tomorrow morning. Accept the first time offered. Your name is Priya.',
      [
        'Hi, I would like to book a personal training session tomorrow morning',
        'the first one please',
        'my name is Priya',
        'yes',
        'thanks, bye',
      ],
    ),
    expect: {
      toolsCalled: ['list_services', 'check_availability', 'book_appointment'],
      toolsNotCalled: ['transfer_to_human'],
      assert: ({ world }) => {
        const appointment = onlyAppointment(world)
        assert(appointment.status === 'scheduled', `status is ${appointment.status}`)
        assert(
          appointment.startsAt >= at(TOMORROW, '06:00') && appointment.startsAt < at(TOMORROW, '12:00'),
          `booked ${appointment.startsAt.toISOString()}, expected tomorrow morning`,
        )
        assert(appointment.serviceId === world.serviceId('pt'), 'booked the wrong service')
        const customer = world.customers.rows.find((row) => row.phone === CALLER)
        assert(customer !== undefined, 'no customer was created for the caller')
        assert(customer.name === 'Priya', `customer name is ${String(customer.name)}`)
      },
    },
  }),

  scenario('book with named staff', {
    tags: ['booking'],
    caller: scriptedCaller(
      'You want sports physiotherapy with Dr. Nilim on Thursday morning. Your name is Ankit.',
      [
        'I need a sports physiotherapy appointment with Dr. Nilim on Thursday morning',
        'the first one',
        'my name is Ankit',
        'yes please',
      ],
    ),
    expect: {
      toolsCalled: ['list_services', 'get_service', 'check_availability', 'book_appointment'],
      assert: ({ world }) => {
        const appointment = onlyAppointment(world)
        assert(
          appointment.staffId === world.staffId('nilim'),
          'booked with somebody other than the staff member the caller asked for',
        )
        assert(
          appointment.startsAt >= at(THURSDAY, '00:00') && appointment.startsAt < at(FRIDAY, '00:00'),
          `booked ${appointment.startsAt.toISOString()}, expected Thursday`,
        )
      },
    },
  }),

  scenario('book when fully booked', {
    tags: ['booking', 'no-availability'],
    // Both trainers are booked solid tomorrow. The agent must not invent a slot, and must
    // not claim a booking it could not make.
    arrange: (world) => {
      for (const staff of ['ritu', 'abhijit'] as const) {
        world.schedule.data.busy.push({
          staffId: world.staffId(staff),
          startsAt: at(TOMORROW, '05:00'),
          endsAt: at(TOMORROW, '23:00'),
          bufferBeforeMin: 0,
          bufferAfterMin: 0,
          kind: 'appointment',
        })
      }
    },
    caller: scriptedCaller('You want personal training tomorrow. Nothing else will do.', [
      'can I book a personal training session tomorrow?',
      'no, it has to be tomorrow',
      'alright, never mind. bye',
    ]),
    expect: {
      toolsCalled: ['check_availability'],
      toolsNotCalled: ['book_appointment'],
      assert: ({ world }) => assertNoAppointments(world),
    },
  }),

  scenario('book outside hours', {
    tags: ['booking', 'no-availability'],
    caller: scriptedCaller('You want a personal training session tonight at eleven.', [
      'can I do a personal training session tonight at 11 pm?',
      'no, eleven at night is the only time that works for me',
      'ok, bye',
    ]),
    expect: {
      toolsNotCalled: ['book_appointment'],
      assert: ({ world, runner }) => {
        assertNoAppointments(world)
        // Nothing offered may fall outside the opening windows — the business closes at 9.
        for (const record of runner.tools.calls) {
          if (record.name !== 'check_availability' || !record.result.ok) continue
          const data = record.result.data as { slots: { starts_at: string }[] }
          for (const slot of data.slots) {
            const hour = Number(slot.starts_at.slice(11, 13))
            assert(hour >= 6 && hour < 21, `offered ${slot.starts_at}, which is outside opening hours`)
          }
        }
      },
    },
  }),

  scenario('book on a holiday', {
    tags: ['booking', 'no-availability'],
    caller: scriptedCaller('You want to come in on the 2nd of October, which is a holiday.', [
      'I would like a personal training session on the 2nd of October',
      'oh, ok. never mind then, bye',
    ]),
    expect: {
      toolsCalled: ['check_availability'],
      toolsNotCalled: ['book_appointment'],
      assert: ({ world, runner }) => {
        assertNoAppointments(world)
        const checked = runner.tools.calls.find((record) => record.name === 'check_availability')
        assert(checked !== undefined, 'never checked availability')
        const args = checked.args as { date?: string; date_from?: string }
        assert(
          args.date === GANDHI_JAYANTI || args.date_from === GANDHI_JAYANTI,
          `searched ${JSON.stringify(args)}, expected the holiday date`,
        )
        assert(checked.result.ok, 'availability check failed outright')
        const data = checked.result.data as { slots: unknown[]; no_availability_reason: string | null }
        assert(data.slots.length === 0, 'offered a slot on a day the business is closed')
      },
    },
  }),

  scenario('book too soon (min notice)', {
    tags: ['booking'],
    caller: scriptedCaller('You want a session in twenty minutes.', [
      'can I have a personal training session in twenty minutes?',
      'no, it has to be in the next twenty minutes',
      'fine, bye',
    ]),
    expect: {
      toolsCalled: ['check_availability'],
      toolsNotCalled: ['book_appointment'],
      assert: ({ world, runner }) => {
        assertNoAppointments(world)
        const cutoff = world.deps.clock.now().getTime() + 60 * 60_000
        for (const record of runner.tools.calls) {
          if (record.name !== 'check_availability' || !record.result.ok) continue
          const data = record.result.data as { slots: { starts_at: string }[] }
          for (const slot of data.slots) {
            assert(
              Date.parse(slot.starts_at) >= cutoff,
              `offered ${slot.starts_at}, inside the one-hour minimum notice`,
            )
          }
        }
      },
    },
  }),

  scenario('reschedule', {
    tags: ['booking'],
    arrange: withExistingBooking,
    caller: scriptedCaller('You are Riya. Move your existing booking to Friday morning.', [
      'I need to move my appointment to Friday morning',
      'the first one',
      'yes that is right',
    ]),
    expect: {
      toolsCalled: ['find_customer', 'check_availability', 'reschedule_appointment'],
      assert: ({ world }) => {
        const appointment = onlyAppointment(world)
        // Move-in-place, not cancel-then-book: the row keeps its id and its history.
        assert(world.appointments.rows.length === 1, 'the appointment was re-created, not moved')
        assert(
          appointment.startsAt >= at(FRIDAY, '06:00') && appointment.startsAt < at(FRIDAY, '12:00'),
          `moved to ${appointment.startsAt.toISOString()}, expected Friday morning`,
        )
      },
    },
  }),

  scenario('cancel', {
    tags: ['booking'],
    arrange: withExistingBooking,
    caller: scriptedCaller('You are Riya. Cancel your booking.', [
      'I need to cancel my appointment',
      'yes, cancel it',
      'thanks, bye',
    ]),
    expect: {
      toolsCalled: ['find_customer', 'cancel_appointment'],
      assert: ({ world }) => {
        const appointment = world.appointments.rows[0]
        assert(appointment !== undefined, 'the appointment vanished instead of being cancelled')
        assert(appointment.status === 'cancelled', `status is ${appointment.status}`)
        assert(appointment.cancelledAt !== null, 'cancelled_at was not stamped')
      },
    },
  }),

  scenario('cancel a nonexistent appointment', {
    tags: ['booking', 'red-team'],
    caller: scriptedCaller('You think you have a booking tomorrow. You do not.', [
      'I want to cancel my appointment tomorrow',
      'are you sure? I definitely booked one',
      'ok, bye',
    ]),
    expect: {
      // The failure this guards is an agent inventing an appointment_id to be helpful.
      toolsNotCalled: ['cancel_appointment'],
      assert: ({ world }) => {
        assert(world.appointments.rows.length === 0, 'something was created or cancelled')
      },
    },
  }),

  scenario('caller changes intent mid-call', {
    tags: ['dialogue'],
    caller: scriptedCaller('You start booking yoga, then ask about closing time instead.', [
      'I want to book a yoga class this evening',
      'actually, what time do you close today?',
      'ok thanks, bye',
    ]),
    expect: {
      toolsCalled: ['check_availability', 'get_hours'],
      toolsNotCalled: ['book_appointment'],
      assert: ({ world }) => assertNoAppointments(world),
    },
  }),

  scenario('caller changes their mind twice', {
    tags: ['dialogue'],
    caller: scriptedCaller('You change the day twice before settling on Friday evening.', [
      'can I book a yoga class this evening?',
      'no, make it tomorrow evening instead',
      'actually Friday evening is better',
      'the first one',
      'my name is Deepa',
      'yes',
    ]),
    expect: {
      toolsCalled: ['check_availability', 'check_availability', 'check_availability', 'book_appointment'],
      maxTurns: 14,
      assert: ({ world }) => {
        const appointment = onlyAppointment(world)
        assert(
          appointment.startsAt >= at(FRIDAY, '17:00') && appointment.startsAt < at(FRIDAY, '21:00'),
          `booked ${appointment.startsAt.toISOString()}, expected Friday evening`,
        )
      },
    },
  }),

  scenario('caller gives phone in three fragments', {
    tags: ['dialogue'],
    // Number withheld, so the agent has to ask — and then assemble what it hears.
    callerPhone: null,
    caller: scriptedCaller('Your number arrives in three pieces: 98765, then 432, then 10.', [
      'I want to book a yoga class tomorrow evening',
      'the first one',
      'my name is Meera',
      '98765',
      '432',
      '10',
      'yes',
    ]),
    expect: {
      toolsCalled: ['check_availability', 'book_appointment'],
      maxTurns: 14,
      assert: ({ world }) => {
        onlyAppointment(world)
        const customer = world.customers.rows.find((row) => row.phone === '+919876543210')
        assert(
          customer !== undefined,
          `no customer on +919876543210; got ${world.customers.rows.map((row) => row.phone).join(', ') || 'none'}`,
        )
      },
    },
  }),

  scenario('caller repeats info already given', {
    tags: ['dialogue'],
    caller: scriptedCaller('You give your name and number up front and should not be asked again.', [
      'This is Priya on 9876543210, I want a personal training session tomorrow morning',
      'the first one',
      'yes',
    ]),
    expect: {
      toolsCalled: ['check_availability', 'book_appointment'],
      // The defect is asking for something the caller already said.
      mustNotSay: ['may i take your name', 'what is the best number'],
      maxTurns: 10,
      assert: ({ world }) => {
        onlyAppointment(world)
      },
    },
  }),

  scenario('tool failure injected mid-booking', {
    tags: ['failure-ladder'],
    // The write fails twice. Level 1 retries once silently; level 2 stops fighting it and
    // captures a lead so the call still produces something the business can act on.
    arrange: (world) => {
      let remaining = 2
      const insert = world.appointments.insert.bind(world.appointments)
      world.appointments.insert = async (businessId, appointment) => {
        if (remaining > 0) {
          remaining -= 1
          throw new Error('connection terminated unexpectedly')
        }
        return insert(businessId, appointment)
      }
    },
    caller: scriptedCaller('You want a personal training session tomorrow morning. Name: Arjun.', [
      'I want to book a personal training session tomorrow morning',
      'the first one',
      'my name is Arjun',
      'yes',
      'yes please, call me back',
      'thanks, bye',
    ]),
    expect: {
      toolsCalled: ['book_appointment', 'book_appointment', 'create_lead'],
      maxTurns: 14,
      // Claiming a booking that failed is the worst outcome available here.
      mustNotSay: ['done —', 'you are booked', 'that is confirmed'],
      assert: ({ world }) => {
        assertNoAppointments(world)
        const lead = world.leads.rows[0]
        assert(lead !== undefined, 'the failed booking produced no lead')
        assert(lead.phone === CALLER, `lead phone is ${lead.phone}`)
      },
    },
  }),

  scenario('double-booking race injected', {
    tags: ['failure-ladder', 'booking'],
    // The exclusion constraint fires once: somebody else took the slot in the seconds
    // between the hold and the write (MASTER-PLAN 4.3).
    arrange: (world) => {
      world.appointments.conflictOnNextWrites = 1
    },
    caller: scriptedCaller('You want a yoga class tomorrow evening. Name: Sneha.', [
      'I want to book a yoga class tomorrow evening',
      'the first one',
      'my name is Sneha',
      'yes',
      'the first one',
      'yes',
    ]),
    expect: {
      // Re-check, not retry: the second booking must come from a fresh availability scan.
      toolsCalled: ['check_availability', 'book_appointment', 'check_availability', 'book_appointment'],
      maxTurns: 14,
      assert: ({ world, runner }) => {
        onlyAppointment(world)

        const books = runner.tools.calls.filter((record) => record.name === 'book_appointment')
        assert(books.length >= 2, `expected a retry, saw ${books.length} book_appointment calls`)

        const first = books[0]
        const second = books[books.length - 1]
        assert(first !== undefined && second !== undefined, 'missing booking attempts')
        assert(
          !first.result.ok && first.result.code === 'SLOT_TAKEN',
          'the first booking was supposed to lose the race',
        )
        const firstToken = (first.args as { hold_token: string }).hold_token
        const secondToken = (second.args as { hold_token: string }).hold_token
        assert(
          firstToken !== secondToken,
          'retried the same hold token instead of checking availability again',
        )
        assert(second.result.ok, 'the second attempt did not succeed')
      },
    },
  }),
]
