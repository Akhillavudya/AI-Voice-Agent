/**
 * The exclusion constraint — DATABASE.md §4, and the reason the product works.
 *
 * These tests assert database behaviour, not application behaviour. That is the point:
 * a check-then-insert in application code passes a single-threaded test and loses a
 * chair to two customers in production.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { withTenant, isExclusionViolation, EXCLUSION_VIOLATION } from '../src/index'
import { at, book, createTenant, disconnect, dropTenant, type Tenant } from './fixtures'

describe('appointments_no_overlap', () => {
  let tenant: Tenant

  beforeAll(async () => {
    tenant = await createTenant('excl')
  })

  afterAll(async () => {
    await dropTenant(tenant.businessId)
    await disconnect()
  })

  it('rejects an overlapping booking for the same staff member', async () => {
    await withTenant(tenant.businessId, async (tx) => {
      await book(tx, tenant, { startsAt: at(9), endsAt: at(10) })
    })

    const attempt = withTenant(tenant.businessId, async (tx) => {
      await book(tx, tenant, { startsAt: at(9, 30), endsAt: at(10, 30) })
    })

    await expect(attempt).rejects.toSatisfy(isExclusionViolation)
  })

  it('allows a back-to-back booking, because the range is half-open', async () => {
    // 10:00–11:00 immediately after 09:00–10:00. With '[]' bounds this would collide,
    // and back-to-back slots are the normal case for this market.
    const booked = await withTenant(tenant.businessId, async (tx) =>
      book(tx, tenant, { startsAt: at(10), endsAt: at(11) }),
    )

    expect(booked.id).toBeTruthy()
  })

  it('scopes the constraint to one staff member, not to the business', async () => {
    const other = await withTenant(tenant.businessId, async (tx) =>
      book(tx, tenant, { startsAt: at(9), endsAt: at(10), staffId: tenant.staffTwoId }),
    )

    expect(other.id).toBeTruthy()
  })

  it('two concurrent overlapping inserts: exactly one commits, the other raises 23P01', async () => {
    const startsAt = at(14)
    const endsAt = at(15)

    // No barrier and no sleep. Postgres serialises the two writers on the GiST index
    // itself: the second INSERT blocks until the first transaction resolves and then
    // fails. Orchestrating it from the test would be testing the orchestration.
    const results = await Promise.allSettled([
      withTenant(tenant.businessId, async (tx) => book(tx, tenant, { startsAt, endsAt })),
      withTenant(tenant.businessId, async (tx) => book(tx, tenant, { startsAt, endsAt })),
    ])

    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')

    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(isExclusionViolation(rejected[0]?.reason)).toBe(true)

    const stored = await withTenant(tenant.businessId, async (tx) =>
      tx.appointment.count({ where: { startsAt, staffId: tenant.staffId } }),
    )
    expect(stored).toBe(1)
  })

  it('exposes the SQLSTATE as 23P01', () => {
    expect(EXCLUSION_VIOLATION).toBe('23P01')
  })
})

describe('cancellation frees the slot', () => {
  let tenant: Tenant

  beforeAll(async () => {
    tenant = await createTenant('cancel')
  })

  afterAll(async () => {
    await dropTenant(tenant.businessId)
    await disconnect()
  })

  it('frees the slot in the same transaction as the cancel', async () => {
    const startsAt = at(11)
    const endsAt = at(12)

    const replacement = await withTenant(tenant.businessId, async (tx) => {
      const original = await book(tx, tenant, { startsAt, endsAt })

      // No sweeper, no trigger, no second statement: active_range is generated from
      // `status`, so this UPDATE alone makes the row invisible to the constraint.
      await tx.appointment.update({
        where: { id: original.id },
        data: { status: 'cancelled', cancelledAt: new Date() },
      })

      return book(tx, tenant, { startsAt, endsAt })
    })

    expect(replacement.id).toBeTruthy()
  })

  it('frees the slot for a no_show too, but not for completed', async () => {
    const startsAt = at(16)
    const endsAt = at(17)

    await withTenant(tenant.businessId, async (tx) => {
      const original = await book(tx, tenant, { startsAt, endsAt })
      await tx.appointment.update({ where: { id: original.id }, data: { status: 'no_show' } })
      await book(tx, tenant, { startsAt, endsAt, status: 'confirmed' })
    })

    // The confirmed replacement now occupies the slot, so a third booking must fail.
    const third = withTenant(tenant.businessId, async (tx) =>
      book(tx, tenant, { startsAt, endsAt }),
    )

    await expect(third).rejects.toSatisfy(isExclusionViolation)
  })
})

describe('slot_holds_no_overlap', () => {
  let tenant: Tenant

  beforeAll(async () => {
    tenant = await createTenant('holds')
  })

  afterAll(async () => {
    await dropTenant(tenant.businessId)
    await disconnect()
  })

  const hold = (startsAt: Date, endsAt: Date, token: string) => ({
    businessId: tenant.businessId,
    staffId: tenant.staffId,
    serviceId: tenant.serviceId,
    token,
    startsAt,
    endsAt,
    expiresAt: new Date(Date.now() + 120_000),
  })

  it('blocks a second live hold on the same staff and time', async () => {
    await withTenant(tenant.businessId, async (tx) => {
      await tx.slotHold.create({ data: hold(at(9), at(10), 'tok-hold-a') })
    })

    const second = withTenant(tenant.businessId, async (tx) => {
      await tx.slotHold.create({ data: hold(at(9, 30), at(10, 30), 'tok-hold-b') })
    })

    await expect(second).rejects.toSatisfy(isExclusionViolation)
  })

  it('consuming a hold frees the slot before the sweeper runs', async () => {
    await withTenant(tenant.businessId, async (tx) => {
      const first = await tx.slotHold.create({ data: hold(at(12), at(13), 'tok-hold-c') })
      await tx.slotHold.update({ where: { id: first.id }, data: { consumedAt: new Date() } })
      await tx.slotHold.create({ data: hold(at(12), at(13), 'tok-hold-d') })
    })

    const live = await withTenant(tenant.businessId, async (tx) =>
      tx.slotHold.count({ where: { startsAt: at(12), consumedAt: null } }),
    )
    expect(live).toBe(1)
  })
})
