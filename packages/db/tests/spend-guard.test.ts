/**
 * The spend guard's view of a call that never ended.
 *
 * `sumMinutesSince` counts in-progress calls on purpose — MASTER-PLAN 6.4's runaway is
 * twenty simultaneous calls that have each been running eleven minutes, and a guard that
 * only sees finished calls reads zero while the money burns. But a row with no
 * `duration_sec` is not necessarily in progress: it can also be a call whose process died,
 * and that row is still there tomorrow morning.
 *
 * Found in Phase 4 the way these are always found — one stale row from a killed dev server
 * billed five and a half hours against a 300-minute cap and took the tenant's line down.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prisma, withTenant } from '../src/index'
import { callRepository } from '../src/repositories/calls'
import { createTenant, dropTenant, type Tenant } from './fixtures'

const MINUTE = 60_000

describe('sumMinutesSince', () => {
  let tenant: Tenant
  const calls = callRepository({ provider: 'mock' })

  beforeAll(async () => {
    tenant = await createTenant('spend')
  })

  afterAll(async () => {
    await dropTenant(tenant.businessId)
    await prisma.$disconnect()
  })

  it('clamps a call that never ended to the hard per-call cap', async () => {
    const startedAt = new Date(Date.now() - 6 * 60 * MINUTE)
    await withTenant(tenant.businessId, async (tx) => {
      await tx.call.create({
        data: {
          businessId: tenant.businessId,
          provider: 'mock',
          providerCallSid: `stale-${Date.now()}`,
          direction: 'inbound',
          fromNumber: '+919876543210',
          toNumber: '+913612345600',
          state: 'active',
          startedAt,
        },
      })
    })

    // Six hours of wall clock, but no call can run past the 15-minute cap, so at most
    // 15 minutes of it can ever have been spent.
    const minutes = await calls.sumMinutesSince(tenant.businessId, new Date(Date.now() - 24 * 60 * MINUTE))
    expect(minutes).toBeGreaterThan(0)
    expect(minutes).toBeLessThanOrEqual(15)
  })

  it('uses the recorded duration for a call that ended', async () => {
    const finished = await withTenant(tenant.businessId, async (tx) =>
      tx.call.create({
        data: {
          businessId: tenant.businessId,
          provider: 'mock',
          providerCallSid: `done-${Date.now()}`,
          direction: 'inbound',
          fromNumber: '+919876543210',
          toNumber: '+913612345600',
          state: 'ended',
          startedAt: new Date(Date.now() - 3 * 60 * MINUTE),
          endedAt: new Date(Date.now() - 2 * 60 * MINUTE),
          durationSec: 60,
        },
      }),
    )
    expect(finished.durationSec).toBe(60)

    // The stale row above (≤ 15) plus this one minute, rounded up.
    const minutes = await calls.sumMinutesSince(tenant.businessId, new Date(Date.now() - 24 * 60 * MINUTE))
    expect(minutes).toBeLessThanOrEqual(16)
  })
})
