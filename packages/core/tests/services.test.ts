/**
 * customers, leads, calls, knowledge, usage, spend-guard.
 *
 * Grouped in one file because each is small and they share a harness. The availability
 * and booking suites are separate for the opposite reason.
 */

import { describe, expect, it } from 'vitest'
import {
  findCustomerByPhone,
  getCustomerHistory,
  isKnownCaller,
  upsertCustomer,
} from '../src/customers'
import { LEAD_DEDUPE_WINDOW_MS, createLead, updateLeadStatus } from '../src/leads'
import {
  CALL_WATCHDOG_IDLE_MS,
  MAX_CALL_DURATION_MS,
  canTransition,
  closeStaleCalls,
  endCall,
  hasExceededDurationCap,
  isTerminal,
  startCall,
  touchCall,
  transitionCall,
} from '../src/calls'
import { MIN_KNOWLEDGE_SCORE, searchKnowledge } from '../src/knowledge'
import {
  billableMinutes,
  estimateOverage,
  periodDayFor,
  recordCallUsage,
  totalsForDay,
} from '../src/usage'
import { checkSpendGuard, resetSpendGuard, tripSpendGuard } from '../src/spend-guard'
import { assertE164, isE164, lastDigits } from '../src/phone'
import { InvalidInputError } from '../src/errors'
import type { Result } from '../src/result'
import {
  FakeAppointmentRepository,
  FakeAuditRepository,
  FakeCallRepository,
  FakeCustomerRepository,
  FakeHoldRepository,
  FakeKnowledgeRepository,
  FakeLeadRepository,
  FakeSpendGuardRepository,
  FakeSubscriptionRepository,
  FakeUsageRepository,
  mutableClock,
} from './fakes'
import { IST, ist } from './fixtures'

const BUSINESS = 'biz-1'
const OTHER = 'biz-2'
const PHONE = '+919876543210'

function expectOk<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`expected ok, got ${result.code}: ${result.message}`)
  return result.data
}
function expectErr<T>(result: Result<T>): Extract<Result<T>, { ok: false }> {
  if (result.ok) throw new Error('expected a failure, got ok')
  return result
}

/* ========================================================================== */
/* phone                                                                      */
/* ========================================================================== */

describe('E.164', () => {
  it('accepts real numbers', () => {
    for (const value of ['+919876543210', '+14155552671', '+442071838750']) {
      expect(isE164(value)).toBe(true)
    }
  })

  it('rejects anything a normaliser should have fixed first', () => {
    // Normalisation is a boundary job (see src/phone.ts). Core refuses rather than
    // guessing a country code from a bare ten digits.
    for (const value of ['9876543210', '09876543210', '+0919876543210', '+91 98765 43210', '']) {
      expect(isE164(value)).toBe(false)
    }
  })

  it('throws a typed error naming the field', () => {
    expect(() => assertE164('customerPhone', '98765')).toThrow(InvalidInputError)
    expect(() => assertE164('customerPhone', '98765')).toThrow(/customerPhone/)
  })

  it('reads back the last four digits for confirmation', () => {
    expect(lastDigits(PHONE)).toBe('3210')
  })
})

/* ========================================================================== */
/* customers                                                                  */
/* ========================================================================== */

describe('customers', () => {
  function harness(now = '2026-06-15T09:00:00.000Z') {
    const customers = new FakeCustomerRepository()
    const appointments = new FakeAppointmentRepository()
    const audit = new FakeAuditRepository()
    const clock = mutableClock(now)
    return { customers, appointments, audit, clock }
  }

  it('returns null for an unknown caller rather than failing', async () => {
    // A new caller is the normal case, not a failure. An error code here would push the
    // agent onto the failure ladder forty times a day.
    const h = harness()
    expect(expectOk(await findCustomerByPhone(h, BUSINESS, PHONE))).toBeNull()
  })

  it('rejects a phone number that is not E.164', async () => {
    const h = harness()
    expect(expectErr(await findCustomerByPhone(h, BUSINESS, '9876543210')).code).toBe(
      'INVALID_INPUT',
    )
  })

  it('finds a caller and summarises their history', async () => {
    const h = harness()
    const customer = await h.customers.insert(BUSINESS, { phone: PHONE, name: 'Priya' })

    await h.appointments.insert(BUSINESS, {
      customerId: customer.id,
      serviceId: 'svc-1',
      staffId: 'stylist-a',
      startsAt: ist('2026-05-01', '10:00'),
      endsAt: ist('2026-05-01', '11:00'),
      source: 'ai_call',
    })
    h.appointments.setStatus(BUSINESS, h.appointments.rows[0]?.id as string, 'completed')

    await h.appointments.insert(BUSINESS, {
      customerId: customer.id,
      serviceId: 'svc-1',
      staffId: 'stylist-a',
      startsAt: ist('2026-06-20', '10:00'),
      endsAt: ist('2026-06-20', '11:00'),
      source: 'ai_call',
    })

    const history = expectOk(await findCustomerByPhone(h, BUSINESS, PHONE))
    expect(history?.totalVisits).toBe(1)
    expect(history?.lastVisitAt).toEqual(ist('2026-05-01', '10:00'))
    expect(history?.upcoming).toHaveLength(1)
    expect(isKnownCaller(history)).toBe(true)
  })

  it('does not count a no-show as a visit', async () => {
    // "Welcome back" to someone who has never walked in is worse than saying nothing.
    const h = harness()
    const customer = await h.customers.insert(BUSINESS, { phone: PHONE, name: 'Priya' })
    await h.appointments.insert(BUSINESS, {
      customerId: customer.id,
      serviceId: 'svc-1',
      staffId: 'stylist-a',
      startsAt: ist('2026-05-01', '10:00'),
      endsAt: ist('2026-05-01', '11:00'),
      source: 'ai_call',
    })
    h.appointments.setStatus(BUSINESS, h.appointments.rows[0]?.id as string, 'no_show')

    const history = expectOk(await findCustomerByPhone(h, BUSINESS, PHONE))
    expect(history?.totalVisits).toBe(0)
    expect(history?.lastVisitAt).toBeNull()
  })

  it('does not count a cancelled future booking as upcoming', async () => {
    const h = harness()
    const customer = await h.customers.insert(BUSINESS, { phone: PHONE })
    await h.appointments.insert(BUSINESS, {
      customerId: customer.id,
      serviceId: 'svc-1',
      staffId: 'stylist-a',
      startsAt: ist('2026-06-20', '10:00'),
      endsAt: ist('2026-06-20', '11:00'),
      source: 'ai_call',
    })
    await h.appointments.cancel(BUSINESS, h.appointments.rows[0]?.id as string, new Date(), null)

    expect(expectOk(await findCustomerByPhone(h, BUSINESS, PHONE))?.upcoming).toEqual([])
  })

  it("does not find another tenant's customer", async () => {
    const h = harness()
    await h.customers.insert(BUSINESS, { phone: PHONE, name: 'Priya' })
    expect(expectOk(await findCustomerByPhone(h, OTHER, PHONE))).toBeNull()
  })

  it('returns NOT_FOUND for an unknown customer id', async () => {
    const h = harness()
    expect(expectErr(await getCustomerHistory(h, BUSINESS, 'cust-nope')).code).toBe('NOT_FOUND')
  })

  it('creates a customer and audits it', async () => {
    const h = harness()
    const data = expectOk(
      await upsertCustomer(h, BUSINESS, { phone: PHONE, name: 'Priya', email: 'p@example.com' }),
    )
    expect(data.created).toBe(true)
    expect(h.audit.actions()).toEqual(['customer.created'])
  })

  it('fills a blank field but never overwrites one that is set', async () => {
    const h = harness()
    await h.customers.insert(BUSINESS, { phone: PHONE, name: 'Priya', email: null })

    const filled = expectOk(
      await upsertCustomer(h, BUSINESS, { phone: PHONE, name: 'Riya', email: 'p@example.com' }),
    )
    // "Rita" and "Gita" sound identical on an Indian mobile line. A transcript does not
    // get to overwrite a record.
    expect(filled.customer.name).toBe('Priya')
    expect(filled.customer.email).toBe('p@example.com')
  })

  it('writes nothing when there is nothing to fill', async () => {
    const h = harness()
    await h.customers.insert(BUSINESS, { phone: PHONE, name: 'Priya' })
    expectOk(await upsertCustomer(h, BUSINESS, { phone: PHONE, name: 'Priya' }))
    expect(h.audit.entries).toEqual([])
  })
})

/* ========================================================================== */
/* leads                                                                      */
/* ========================================================================== */

describe('leads', () => {
  function harness(now = '2026-06-15T09:00:00.000Z') {
    const leads = new FakeLeadRepository()
    const customers = new FakeCustomerRepository()
    const audit = new FakeAuditRepository()
    const clock = mutableClock(now)
    leads.now = clock.now()
    return { leads, customers, audit, clock }
  }

  it('captures a lead and audits it', async () => {
    const h = harness()
    const data = expectOk(
      await createLead(h, BUSINESS, {
        name: 'Priya',
        phone: PHONE,
        interest: 'Balayage pricing',
        callId: 'call-1',
      }),
    )

    expect(data.deduplicated).toBe(false)
    expect(data.lead).toMatchObject({ status: 'new', source: 'ai_call', callId: 'call-1' })
    expect(h.audit.actions()).toEqual(['lead.created'])
  })

  it('links the lead to an existing customer record', async () => {
    const h = harness()
    const customer = await h.customers.insert(BUSINESS, { phone: PHONE, name: 'Priya' })
    const data = expectOk(
      await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Colour' }),
    )
    expect(data.lead.customerId).toBe(customer.id)
  })

  it('deduplicates a redial inside the window', async () => {
    // The line dropped and they rang back. One enquiry, not two rows on the dashboard.
    const h = harness()
    const first = expectOk(
      await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Colour' }),
    )
    h.clock.advance(LEAD_DEDUPE_WINDOW_MS - 1)
    h.leads.now = h.clock.now()

    const second = expectOk(
      await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Colour' }),
    )
    expect(second.deduplicated).toBe(true)
    expect(second.lead.id).toBe(first.lead.id)
    expect(h.leads.rows).toHaveLength(1)
  })

  it('creates a second lead once the window has passed', async () => {
    const h = harness()
    await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Colour' })
    h.clock.advance(LEAD_DEDUPE_WINDOW_MS + 1)
    h.leads.now = h.clock.now()

    expect(
      expectOk(await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Cut' }))
        .deduplicated,
    ).toBe(false)
    expect(h.leads.rows).toHaveLength(2)
  })

  it('creates a second lead when the first has already been picked up', async () => {
    // Once someone on the team has touched it, a second call is new information.
    const h = harness()
    const first = expectOk(
      await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Colour' }),
    )
    await updateLeadStatus(h, BUSINESS, first.lead.id, 'contacted')

    expect(
      expectOk(await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Colour' }))
        .deduplicated,
    ).toBe(false)
  })

  it('rejects a phone number that is not E.164', async () => {
    const h = harness()
    expect(
      expectErr(await createLead(h, BUSINESS, { name: 'Priya', phone: '98765', interest: 'x' }))
        .code,
    ).toBe('INVALID_INPUT')
  })

  it("returns NOT_FOUND when updating another tenant's lead", async () => {
    const h = harness()
    const lead = expectOk(
      await createLead(h, BUSINESS, { name: 'Priya', phone: PHONE, interest: 'Colour' }),
    )
    expect(expectErr(await updateLeadStatus(h, OTHER, lead.lead.id, 'converted')).code).toBe(
      'NOT_FOUND',
    )
  })
})

/* ========================================================================== */
/* calls                                                                      */
/* ========================================================================== */

describe('calls', () => {
  function harness(now = '2026-06-15T09:00:00.000Z') {
    const calls = new FakeCallRepository()
    const holds = new FakeHoldRepository()
    const audit = new FakeAuditRepository()
    const clock = mutableClock(now)
    return { calls, holds, audit, clock }
  }

  const inbound = { providerCallSid: 'CA-1', fromNumber: PHONE, toNumber: '+918000000000' }

  it('records an inbound call', async () => {
    const h = harness()
    const data = expectOk(await startCall(h, BUSINESS, inbound))
    expect(data.created).toBe(true)
    expect(data.call.state).toBe('ringing')
  })

  it('treats a redelivered webhook as a no-op', async () => {
    // Providers retry. A 500 here just makes them retry harder.
    const h = harness()
    const first = expectOk(await startCall(h, BUSINESS, inbound))
    const second = expectOk(await startCall(h, BUSINESS, inbound))

    expect(second.created).toBe(false)
    expect(second.call.id).toBe(first.call.id)
    expect(h.calls.rows).toHaveLength(1)
  })

  it('walks the state machine', async () => {
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))

    expectOk(await transitionCall(h, BUSINESS, call.id, 'connecting'))
    const greeting = expectOk(await transitionCall(h, BUSINESS, call.id, 'greeting'))
    expect(greeting.answeredAt).toEqual(h.clock.now())

    expectOk(await transitionCall(h, BUSINESS, call.id, 'active'))
    expectOk(await transitionCall(h, BUSINESS, call.id, 'tool_pending'))
    expect(expectOk(await transitionCall(h, BUSINESS, call.id, 'active')).state).toBe('active')
  })

  it('refuses an illegal transition', async () => {
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))
    expect(expectErr(await transitionCall(h, BUSINESS, call.id, 'active')).code).toBe(
      'INVALID_INPUT',
    )
  })

  it('treats a transition to the current state as a no-op', async () => {
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))
    expect(expectOk(await transitionCall(h, BUSINESS, call.id, 'ringing')).state).toBe('ringing')
  })

  it('knows which states are terminal', () => {
    expect(isTerminal('ended')).toBe(true)
    expect(isTerminal('transferred')).toBe(true)
    expect(isTerminal('voicemail')).toBe(true)
    expect(isTerminal('active')).toBe(false)
    expect(canTransition('ended', 'active')).toBe(false)
    expect(canTransition('transferred', 'ended')).toBe(false)
  })

  it('stamps last activity so the watchdog has something to read', async () => {
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))
    h.clock.advance(5_000)
    await touchCall(h, BUSINESS, call.id)

    expect(h.calls.rows[0]?.lastActivityAt).toEqual(h.clock.now())
  })

  it('ends a call, computes duration, and releases its holds', async () => {
    // MASTER-PLAN 4.3 mitigation 1: hanging up mid-booking must free the calendar now,
    // not at the end of the TTL.
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))
    await h.holds.insert(BUSINESS, {
      staffId: 'stylist-a',
      serviceId: 'svc-1',
      callId: call.id,
      token: 'tok-1',
      startsAt: ist('2026-06-15', '15:00'),
      endsAt: ist('2026-06-15', '16:00'),
      expiresAt: new Date(h.clock.now().getTime() + 120_000),
    })

    h.clock.advance(95_000)
    const ended = expectOk(await endCall(h, BUSINESS, { callId: call.id, reason: 'caller_hangup' }))

    expect(ended.state).toBe('ended')
    expect(ended.durationSec).toBe(95)
    expect(ended.endReason).toBe('caller_hangup')
    expect(h.holds.rows).toEqual([])
  })

  it('does not re-end a call that is already terminal', async () => {
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))
    await endCall(h, BUSINESS, { callId: call.id, reason: 'caller_hangup' })
    h.clock.advance(60_000)

    const again = expectOk(await endCall(h, BUSINESS, { callId: call.id, reason: 'again' }))
    expect(again.endReason).toBe('caller_hangup')
  })

  it('flags the 15-minute hard cap', () => {
    const started = new Date('2026-06-15T09:00:00Z')
    const call = { startedAt: started } as never
    expect(
      hasExceededDurationCap(call, new Date(started.getTime() + MAX_CALL_DURATION_MS - 1)),
    ).toBe(false)
    expect(hasExceededDurationCap(call, new Date(started.getTime() + MAX_CALL_DURATION_MS))).toBe(
      true,
    )
  })

  it('closes calls stuck with no activity', async () => {
    // "Never let a Call row sit at active forever — it corrupts every analytics number
    // you have."
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))
    await transitionCall(h, BUSINESS, call.id, 'connecting')

    h.clock.advance(CALL_WATCHDOG_IDLE_MS + 1_000)
    const result = await closeStaleCalls(h, BUSINESS)

    expect(result.closed).toEqual([call.id])
    expect(h.calls.rows[0]?.state).toBe('ended')
    expect(h.calls.rows[0]?.endReason).toBe('watchdog_timeout')
  })

  it('leaves an active call alone', async () => {
    const h = harness()
    const { call } = expectOk(await startCall(h, BUSINESS, inbound))
    h.clock.advance(CALL_WATCHDOG_IDLE_MS - 1_000)
    await touchCall(h, BUSINESS, call.id)
    h.clock.advance(1_000)

    expect((await closeStaleCalls(h, BUSINESS)).closed).toEqual([])
  })

  it('sweeps every tenant when given no business', async () => {
    const h = harness()
    await startCall(h, BUSINESS, inbound)
    await startCall(h, OTHER, { ...inbound, providerCallSid: 'CA-2' })
    h.clock.advance(CALL_WATCHDOG_IDLE_MS + 1_000)

    expect((await closeStaleCalls(h, null)).closed).toHaveLength(2)
  })
})

/* ========================================================================== */
/* knowledge                                                                  */
/* ========================================================================== */

describe('knowledge', () => {
  function harness() {
    const knowledge = new FakeKnowledgeRepository()
    knowledge.rows.push(
      {
        id: 'k1',
        businessId: BUSINESS,
        kind: 'faq',
        question: 'Do you do walk-ins?',
        answer: 'Walk-ins welcome before 4pm.',
        isActive: true,
      },
      {
        id: 'k2',
        businessId: BUSINESS,
        kind: 'policy',
        question: null,
        answer: 'Cancellations need 24 hours notice.',
        isActive: true,
      },
      {
        id: 'k3',
        businessId: BUSINESS,
        kind: 'faq',
        question: 'Parking?',
        answer: 'Street parking outside.',
        isActive: false,
      },
    )
    return { knowledge }
  }

  it('returns confident matches', async () => {
    const h = harness()
    h.knowledge.scorer = (_query, entry) => (entry.id === 'k1' ? 0.9 : 0.1)

    const answer = expectOk(await searchKnowledge(h, BUSINESS, 'can I just walk in?'))
    expect(answer.noConfidentMatch).toBe(false)
    expect(answer.matches.map((match) => match.entry.id)).toEqual(['k1'])
  })

  it('reports no confident match rather than handing over a weak one', async () => {
    // 5.1: the agent must not fill this gap. It says it does not have the information
    // and offers to connect the caller — and it can only do that if it is told.
    const h = harness()
    h.knowledge.scorer = () => MIN_KNOWLEDGE_SCORE - 0.01

    const answer = expectOk(await searchKnowledge(h, BUSINESS, 'do you sell gift cards?'))
    expect(answer.noConfidentMatch).toBe(true)
    expect(answer.matches).toEqual([])
  })

  it('drops results far behind the best one', async () => {
    // Noise in the context window is what a model blends into a confident wrong answer.
    const h = harness()
    h.knowledge.scorer = (_query, entry) => (entry.id === 'k1' ? 0.95 : 0.65)

    const answer = expectOk(await searchKnowledge(h, BUSINESS, 'walk in'))
    expect(answer.matches.map((match) => match.entry.id)).toEqual(['k1'])
  })

  it('keeps two results that are close together', async () => {
    const h = harness()
    h.knowledge.scorer = (_query, entry) => (entry.id === 'k1' ? 0.9 : 0.85)

    const answer = expectOk(await searchKnowledge(h, BUSINESS, 'policy'))
    expect(answer.matches).toHaveLength(2)
  })

  it('never returns an inactive entry', async () => {
    const h = harness()
    h.knowledge.scorer = () => 1

    const answer = expectOk(await searchKnowledge(h, BUSINESS, 'parking'))
    expect(answer.matches.map((match) => match.entry.id)).not.toContain('k3')
  })

  it('returns no confident match for an empty question', async () => {
    const h = harness()
    expect(expectOk(await searchKnowledge(h, BUSINESS, '   ')).noConfidentMatch).toBe(true)
  })

  it("never reaches another tenant's knowledge", async () => {
    const h = harness()
    h.knowledge.scorer = () => 1
    expect(expectOk(await searchKnowledge(h, OTHER, 'walk in')).matches).toEqual([])
  })
})

/* ========================================================================== */
/* usage                                                                      */
/* ========================================================================== */

describe('usage', () => {
  it('rounds billable minutes up, the way the carrier does', () => {
    expect(billableMinutes(0)).toBe(0)
    expect(billableMinutes(1)).toBe(1)
    expect(billableMinutes(59)).toBe(1)
    expect(billableMinutes(60)).toBe(1)
    expect(billableMinutes(61)).toBe(2)
    expect(billableMinutes(600)).toBe(10)
  })

  it('refuses a negative duration', () => {
    expect(() => billableMinutes(-1)).toThrow(InvalidInputError)
  })

  it('attributes a call to the business-local day, not the UTC day', () => {
    // 20:00 UTC on 14 June is already 01:30 on 15 June in Kolkata. Billing it to the
    // 14th would put a customer's midnight call on the previous day's invoice.
    expect(periodDayFor(IST, new Date('2026-06-14T20:00:00Z'))).toBe('2026-06-15')
    expect(periodDayFor('UTC', new Date('2026-06-14T20:00:00Z'))).toBe('2026-06-14')
  })

  it('meters a finished call', async () => {
    const usage = new FakeUsageRepository()
    expectOk(
      await recordCallUsage({ usage }, BUSINESS, {
        timeZone: IST,
        call: {
          startedAt: ist('2026-06-15', '10:00'),
          durationSec: 95,
          costMinor: 400,
          tokensIn: 900,
          tokensOut: 300,
        },
      }),
    )

    expect(
      expectOk(await totalsForDay({ usage }, BUSINESS, IST, ist('2026-06-15', '23:00'))),
    ).toEqual({
      periodStart: '2026-06-15',
      calls: 1,
      minutes: 2,
      appointments: 0,
      aiTokens: 1_200,
    })
  })

  it('attributes a call to the day it started, not the day it ended', async () => {
    const usage = new FakeUsageRepository()
    await recordCallUsage({ usage }, BUSINESS, {
      timeZone: IST,
      call: {
        startedAt: ist('2026-06-15', '23:58'),
        durationSec: 480,
        costMinor: 0,
        tokensIn: 0,
        tokensOut: 0,
      },
    })

    expect(await usage.find(BUSINESS, '2026-06-15', 'minutes')).toMatchObject({ value: 8 })
    expect(await usage.find(BUSINESS, '2026-06-16', 'minutes')).toBeNull()
  })

  it('accumulates rather than overwriting', async () => {
    const usage = new FakeUsageRepository()
    for (let index = 0; index < 3; index += 1) {
      await recordCallUsage({ usage }, BUSINESS, {
        timeZone: IST,
        call: {
          startedAt: ist('2026-06-15', '10:00'),
          durationSec: 60,
          costMinor: 0,
          tokensIn: 0,
          tokensOut: 0,
        },
      })
    }
    expect(await usage.find(BUSINESS, '2026-06-15', 'calls')).toMatchObject({ value: 3 })
  })

  it('prices overage in integer minor units', async () => {
    const usage = new FakeUsageRepository()
    const subscriptions = new FakeSubscriptionRepository()
    subscriptions.rows = [
      {
        businessId: BUSINESS,
        plan: 'growth',
        status: 'active',
        currentPeriodStart: ist('2026-06-01', '00:00'),
        currentPeriodEnd: ist('2026-07-01', '00:00'),
        includedMinutes: 10,
        minuteOverageMinor: 350,
      },
    ]
    await usage.increment(BUSINESS, '2026-06-10', 'minutes', 7)
    await usage.increment(BUSINESS, '2026-06-12', 'minutes', 8)

    const estimate = expectOk(
      await estimateOverage({ usage, subscriptions }, BUSINESS, IST, ist('2026-06-15', '12:00')),
    )
    expect(estimate).toEqual({
      includedMinutes: 10,
      usedMinutes: 15,
      overageMinutes: 5,
      overageMinor: 1_750,
    })
    expect(Number.isInteger(estimate?.overageMinor)).toBe(true)
  })

  it('returns null when there is no subscription', async () => {
    const estimate = expectOk(
      await estimateOverage(
        { usage: new FakeUsageRepository(), subscriptions: new FakeSubscriptionRepository() },
        BUSINESS,
        IST,
        ist('2026-06-15', '12:00'),
      ),
    )
    expect(estimate).toBeNull()
  })
})

/* ========================================================================== */
/* spend guard                                                                */
/* ========================================================================== */

describe('spend guard', () => {
  function harness(now = '2026-06-15T12:00:00.000Z') {
    const spendGuards = new FakeSpendGuardRepository()
    const calls = new FakeCallRepository()
    const clock = mutableClock(now)
    return { spendGuards, calls, clock }
  }

  async function burn(h: ReturnType<typeof harness>, minutes: number, costMinor: number) {
    const call = await h.calls.insert(BUSINESS, {
      providerCallSid: `CA-${h.calls.rows.length}`,
      fromNumber: PHONE,
      toNumber: '+918000000000',
      startedAt: ist('2026-06-15', '10:00'),
    })
    await h.calls.update(BUSINESS, call.id, { durationSec: minutes * 60, costMinor })
  }

  it('allows a call when no cap is configured', async () => {
    // A tenant who never set a cap must not have their line silently stop working.
    const h = harness()
    const verdict = expectOk(await checkSpendGuard(h, BUSINESS, IST))
    expect(verdict.allowed).toBe(true)
  })

  it('allows a call under the cap', async () => {
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 100,
        dailyCostCapMinor: 100_000,
        isTripped: false,
        trippedAt: null,
        autoReset: true,
      },
    ]
    await burn(h, 40, 5_000)

    const verdict = expectOk(await checkSpendGuard(h, BUSINESS, IST))
    expect(verdict.allowed).toBe(true)
    expect(verdict.usage.minutesUsed).toBe(40)
  })

  it('stops at the cap, not one past it', async () => {
    // Someone who sets 100 expects to be stopped at 100.
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 100,
        dailyCostCapMinor: 0,
        isTripped: false,
        trippedAt: null,
        autoReset: true,
      },
    ]
    await burn(h, 100, 0)

    const verdict = expectOk(await checkSpendGuard(h, BUSINESS, IST))
    expect(verdict).toMatchObject({ allowed: false, reason: 'minutes' })
  })

  it('trips on cost independently of minutes', async () => {
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 10_000,
        dailyCostCapMinor: 50_000,
        isTripped: false,
        trippedAt: null,
        autoReset: true,
      },
    ]
    await burn(h, 5, 60_000)

    expect(expectOk(await checkSpendGuard(h, BUSINESS, IST))).toMatchObject({
      allowed: false,
      reason: 'cost',
    })
  })

  it('counts calls that are still running', async () => {
    // The whole point. usage_records is written when a call *ends*, so during a runaway
    // it reads zero while the money is going out of the door.
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 30,
        dailyCostCapMinor: 0,
        isTripped: false,
        trippedAt: null,
        autoReset: true,
      },
    ]
    for (let index = 0; index < 3; index += 1) await burn(h, 11, 0)

    expect(expectOk(await checkSpendGuard(h, BUSINESS, IST)).allowed).toBe(false)
  })

  it('keeps a hand-tripped guard tripped', async () => {
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 10_000,
        dailyCostCapMinor: 10_000_000,
        isTripped: true,
        trippedAt: ist('2026-06-15', '09:00'),
        autoReset: false,
      },
    ]
    expect(expectOk(await checkSpendGuard(h, BUSINESS, IST))).toMatchObject({
      allowed: false,
      reason: 'manual',
    })
  })

  it('auto-resets a guard tripped on a previous business day', async () => {
    // Tripped at 23:50 yesterday must be clear by 00:01 today, not 24 hours later.
    const h = harness('2026-06-15T00:05:00.000Z') // 05:35 on the 15th, IST
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 100,
        dailyCostCapMinor: 0,
        isTripped: true,
        trippedAt: ist('2026-06-14', '23:50'),
        autoReset: true,
      },
    ]
    expect(expectOk(await checkSpendGuard(h, BUSINESS, IST)).allowed).toBe(true)
  })

  it('does not auto-reset a guard tripped earlier the same day', async () => {
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 10_000,
        dailyCostCapMinor: 0,
        isTripped: true,
        trippedAt: ist('2026-06-15', '09:00'),
        autoReset: true,
      },
    ]
    expect(expectOk(await checkSpendGuard(h, BUSINESS, IST)).allowed).toBe(false)
  })

  it('records and clears a trip', async () => {
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 10,
        dailyCostCapMinor: 0,
        isTripped: false,
        trippedAt: null,
        autoReset: false,
      },
    ]
    expect(expectOk(await tripSpendGuard(h, BUSINESS))).toMatchObject({ isTripped: true })
    expect(expectOk(await resetSpendGuard(h, BUSINESS))).toMatchObject({
      isTripped: false,
      trippedAt: null,
    })
  })

  it("counts only this tenant's spending", async () => {
    const h = harness()
    h.spendGuards.rows = [
      {
        businessId: BUSINESS,
        dailyMinuteCap: 30,
        dailyCostCapMinor: 0,
        isTripped: false,
        trippedAt: null,
        autoReset: true,
      },
    ]
    const other = await h.calls.insert(OTHER, {
      providerCallSid: 'CA-other',
      fromNumber: PHONE,
      toNumber: '+918000000000',
      startedAt: ist('2026-06-15', '10:00'),
    })
    await h.calls.update(OTHER, other.id, { durationSec: 100 * 60 })

    expect(expectOk(await checkSpendGuard(h, BUSINESS, IST)).allowed).toBe(true)
  })
})
