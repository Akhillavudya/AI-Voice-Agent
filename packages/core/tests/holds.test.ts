/**
 * The hold pattern — MASTER-PLAN 5.4.
 *
 * The one that matters most is "a hold expiring between check_availability and
 * book_appointment", which is the whole reason holds have a TTL rather than a lock.
 */

import { describe, expect, it } from 'vitest'
import {
  HOLD_TTL_MS,
  consumeHold,
  createHolds,
  releaseHoldsForCall,
  sweepExpired,
} from '../src/holds'
import {
  HoldConsumedError,
  HoldExpiredError,
  HoldMismatchError,
  HoldNotFoundError,
  InvalidInputError,
} from '../src/errors'
import { FakeHoldRepository, counterTokens, mutableClock } from './fakes'
import { ist } from './fixtures'

const BUSINESS = 'biz-1'
const OTHER_BUSINESS = 'biz-2'
const CALL = 'call-1'
const NOW = '2026-06-15T09:00:00.000Z'

function setup(now: string = NOW) {
  const holds = new FakeHoldRepository()
  const clock = mutableClock(now)
  return { holds, clock, tokens: counterTokens(), deps: { holds, clock, tokens: counterTokens() } }
}

const slotAt = (from: string, to: string, staffId = 'stylist-a') => ({
  staffId,
  startsAt: ist('2026-06-15', from),
  endsAt: ist('2026-06-15', to),
})

describe('createHolds', () => {
  it('reserves each slot for 120 seconds', async () => {
    const { holds, clock, tokens } = setup()
    const result = await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00'), slotAt('11:00', '12:00'), slotAt('15:00', '16:00')],
    })

    expect(result.holds).toHaveLength(3)
    expect(result.conflicted).toEqual([])
    for (const hold of result.holds) {
      expect(hold.expiresAt.getTime() - clock.now().getTime()).toBe(HOLD_TTL_MS)
      expect(hold.callId).toBe(CALL)
      expect(hold.consumedAt).toBeNull()
    }
  })

  it('gives every hold a distinct opaque token that is not the row id', async () => {
    const { holds, clock, tokens } = setup()
    const result = await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00'), slotAt('11:00', '12:00')],
    })

    const values = result.holds.map((hold) => hold.token)
    expect(new Set(values).size).toBe(2)
    for (const hold of result.holds) expect(hold.token).not.toBe(hold.id)
  })

  it('keeps the slots that succeeded when one loses a race', async () => {
    // Two of three is a perfectly good answer to give a caller. Failing all three
    // because another caller took one would be strictly worse than the truth.
    const { holds, clock, tokens } = setup()
    holds.conflictOnNextInserts = 1

    const result = await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00'), slotAt('11:00', '12:00'), slotAt('15:00', '16:00')],
    })

    expect(result.holds).toHaveLength(2)
    expect(result.conflicted).toHaveLength(1)
    expect(result.conflicted[0]?.startsAt).toEqual(ist('2026-06-15', '10:00'))
  })

  it('refuses to hold the same staff and time for two callers', async () => {
    // `slot_holds_no_overlap` — this is the constraint that stops two concurrent callers
    // both being offered 15:30 (MASTER-PLAN 4.3).
    const { holds, clock, tokens } = setup()
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: 'call-a',
      slots: [slotAt('15:30', '16:30')],
    })

    const second = await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: 'call-b',
      slots: [slotAt('16:00', '17:00')],
    })

    expect(second.holds).toEqual([])
    expect(second.conflicted).toHaveLength(1)
  })

  it('lets two staff hold the same time', async () => {
    const { holds, clock, tokens } = setup()
    const result = await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('15:30', '16:30', 'stylist-a'), slotAt('15:30', '16:30', 'stylist-b')],
    })
    expect(result.holds).toHaveLength(2)
  })

  it('rejects a slot that does not advance', async () => {
    const { holds, clock, tokens } = setup()
    await expect(
      createHolds({ holds, clock, tokens }, BUSINESS, {
        serviceId: 'svc-1',
        callId: CALL,
        slots: [slotAt('15:00', '15:00')],
      }),
    ).rejects.toThrow(InvalidInputError)
  })

  it('rejects a nonsensical TTL', async () => {
    const { holds, clock, tokens } = setup()
    await expect(
      createHolds({ holds, clock, tokens }, BUSINESS, {
        serviceId: 'svc-1',
        callId: CALL,
        slots: [slotAt('15:00', '16:00')],
        ttlMs: 0,
      }),
    ).rejects.toThrow(InvalidInputError)
  })
})

describe('consumeHold', () => {
  async function held() {
    const { holds, clock, tokens } = setup()
    const created = await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00'), slotAt('11:00', '12:00'), slotAt('15:00', '16:00')],
    })
    return { holds, clock, created: created.holds }
  }

  it('locks the row before reading it', async () => {
    const { holds, clock, created } = await held()
    const before = holds.lockCount

    await consumeHold({ holds, clock }, BUSINESS, { token: created[0]?.token as string })
    // MASTER-PLAN 5.4 step 4a. Without the SELECT FOR UPDATE, two concurrent bookings of
    // the same token both see consumed_at IS NULL.
    expect(holds.lockCount).toBe(before + 1)
  })

  it('consumes a live hold and stamps the time', async () => {
    const { holds, clock, created } = await held()
    const consumed = await consumeHold({ holds, clock }, BUSINESS, {
      token: created[0]?.token as string,
    })

    expect(consumed.consumedAt).toEqual(clock.now())
    expect(holds.rows.find((row) => row.id === consumed.id)?.consumedAt).toEqual(clock.now())
  })

  it("releases the call's other holds when asked", async () => {
    // MASTER-PLAN 5.4 step 4d. The caller took 10:00; nobody should be kept out of
    // 11:00 and 15:00 for the rest of the TTL.
    const { holds, clock, created } = await held()
    await consumeHold({ holds, clock }, BUSINESS, {
      token: created[0]?.token as string,
      releaseSiblings: true,
    })

    expect(holds.rows).toHaveLength(1)
    expect(holds.rows[0]?.id).toBe(created[0]?.id)
  })

  it('leaves the siblings alone when not asked', async () => {
    const { holds, clock, created } = await held()
    await consumeHold({ holds, clock }, BUSINESS, { token: created[0]?.token as string })
    expect(holds.rows).toHaveLength(3)
  })

  it('rejects an expired hold', async () => {
    // The required edge: the hold expired between check_availability and
    // book_appointment. The caller took slightly too long to say yes.
    const { holds, clock, created } = await held()
    clock.advance(HOLD_TTL_MS + 1)

    await expect(
      consumeHold({ holds, clock }, BUSINESS, { token: created[0]?.token as string }),
    ).rejects.toThrow(HoldExpiredError)
  })

  it('rejects a hold expiring at exactly now', async () => {
    // Half-open, like everything else here: a hold whose expiry *is* now has run out.
    const { holds, clock, created } = await held()
    clock.advance(HOLD_TTL_MS)

    await expect(
      consumeHold({ holds, clock }, BUSINESS, { token: created[0]?.token as string }),
    ).rejects.toThrow(HoldExpiredError)
  })

  it('accepts a hold one millisecond before expiry', async () => {
    const { holds, clock, created } = await held()
    clock.advance(HOLD_TTL_MS - 1)

    const consumed = await consumeHold({ holds, clock }, BUSINESS, {
      token: created[0]?.token as string,
    })
    expect(consumed.consumedAt).not.toBeNull()
  })

  it('reports expiry rather than consumption for a stale unconsumed hold', async () => {
    // The distinction matters to the agent: "that time has gone" and "you already booked
    // that" are different sentences and only one of them is true.
    const { holds, clock, created } = await held()
    clock.advance(HOLD_TTL_MS * 2)

    await expect(
      consumeHold({ holds, clock }, BUSINESS, { token: created[1]?.token as string }),
    ).rejects.toBeInstanceOf(HoldExpiredError)
  })

  it('rejects a hold that was already consumed', async () => {
    const { holds, clock, created } = await held()
    const token = created[0]?.token as string
    await consumeHold({ holds, clock }, BUSINESS, { token })

    await expect(consumeHold({ holds, clock }, BUSINESS, { token })).rejects.toThrow(
      HoldConsumedError,
    )
  })

  it('rejects an unknown token', async () => {
    const { holds, clock } = await held()
    await expect(consumeHold({ holds, clock }, BUSINESS, { token: 'not-a-token' })).rejects.toThrow(
      HoldNotFoundError,
    )
  })

  it("rejects another tenant's token as not-found, never as forbidden", async () => {
    // MASTER-PLAN 4.4: forbidden leaks existence.
    const { holds, clock, created } = await held()
    await expect(
      consumeHold({ holds, clock }, OTHER_BUSINESS, { token: created[0]?.token as string }),
    ).rejects.toThrow(HoldNotFoundError)
  })

  it("rejects another call's token", async () => {
    // A model that has been read a token by a caller must not be able to spend someone
    // else's reservation with it.
    const { holds, clock, created } = await held()
    await expect(
      consumeHold({ holds, clock }, BUSINESS, {
        token: created[0]?.token as string,
        callId: 'call-someone-else',
      }),
    ).rejects.toThrow(HoldMismatchError)
  })

  it('rejects a token held for a different service', async () => {
    const { holds, clock, created } = await held()
    await expect(
      consumeHold({ holds, clock }, BUSINESS, {
        token: created[0]?.token as string,
        serviceId: 'svc-different',
      }),
    ).rejects.toThrow(HoldMismatchError)
  })

  it('gives every rejection the same message, so nothing leaks', async () => {
    // The model relays these. "That time is no longer being held" is true for all of
    // them and tells a caller nothing about anyone else's call.
    const { holds, clock, created } = await held()
    const messages: string[] = []

    for (const attempt of [
      { token: 'nope' },
      { token: created[0]?.token as string, callId: 'other-call' },
      { token: created[0]?.token as string, serviceId: 'other-service' },
    ]) {
      await consumeHold({ holds, clock }, BUSINESS, attempt).catch((error: unknown) => {
        messages.push((error as Error).message)
      })
    }

    expect(new Set(messages).size).toBe(1)
  })
})

describe('releaseHoldsForCall', () => {
  it('drops every hold belonging to the call', async () => {
    // MASTER-PLAN 4.3 mitigation 1: the caller hung up mid-booking.
    const { holds, clock, tokens } = setup()
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00'), slotAt('11:00', '12:00')],
    })
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: 'call-other',
      slots: [slotAt('15:00', '16:00')],
    })

    const released = await releaseHoldsForCall({ holds }, BUSINESS, CALL)

    expect(released).toBe(2)
    expect(holds.rows).toHaveLength(1)
    expect(holds.rows[0]?.callId).toBe('call-other')
  })

  it("does not touch another tenant's holds", async () => {
    const { holds, clock, tokens } = setup()
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00')],
    })
    expect(await releaseHoldsForCall({ holds }, OTHER_BUSINESS, CALL)).toBe(0)
    expect(holds.rows).toHaveLength(1)
  })
})

describe('sweepExpired', () => {
  it('deletes expired unconsumed holds and nothing else', async () => {
    const { holds, clock, tokens } = setup()
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00'), slotAt('11:00', '12:00')],
    })
    // A consumed hold is history, not garbage: it is what the appointment was made from.
    await consumeHold({ holds, clock }, BUSINESS, { token: holds.rows[0]?.token as string })

    clock.advance(HOLD_TTL_MS + 1)
    const swept = await sweepExpired({ holds, clock })

    expect(swept).toBe(1)
    expect(holds.rows).toHaveLength(1)
    expect(holds.rows[0]?.consumedAt).not.toBeNull()
  })

  it('leaves live holds alone', async () => {
    const { holds, clock, tokens } = setup()
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00')],
    })
    clock.advance(HOLD_TTL_MS - 1)
    expect(await sweepExpired({ holds, clock })).toBe(0)
  })

  it('scopes to one tenant when asked', async () => {
    const { holds, clock, tokens } = setup()
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00')],
    })
    await createHolds({ holds, clock, tokens }, OTHER_BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00')],
    })
    clock.advance(HOLD_TTL_MS + 1)

    expect(await sweepExpired({ holds, clock }, { businessId: BUSINESS })).toBe(1)
    expect(holds.rows.map((row) => row.businessId)).toEqual([OTHER_BUSINESS])
  })

  it('caps one pass so a backlog cannot hold a long transaction open', async () => {
    const { holds, clock, tokens } = setup()
    await createHolds({ holds, clock, tokens }, BUSINESS, {
      serviceId: 'svc-1',
      callId: CALL,
      slots: [slotAt('10:00', '11:00'), slotAt('11:00', '12:00'), slotAt('12:00', '13:00')],
    })
    clock.advance(HOLD_TTL_MS + 1)

    expect(await sweepExpired({ holds, clock }, { limit: 2 })).toBe(2)
    expect(holds.rows).toHaveLength(1)
  })
})
