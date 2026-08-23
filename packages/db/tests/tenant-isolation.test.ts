/**
 * Tenant isolation — both layers. DATABASE.md §6.
 *
 *   Layer 1, RLS:        a cross-tenant read returns nothing
 *   Layer 2, the guard:  an unscoped read throws instead of returning nothing
 *
 * The distinction matters. "Returns nothing" is correct but unreadable in an incident;
 * "throws TenantScopeError naming the model" is a bug report.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  prisma,
  withTenant,
  withUser,
  currentBusinessId,
  hasTenantScope,
  TenantScopeError,
  TenantScopeConflictError,
  InvalidBusinessIdError,
  isNotFound,
  TENANT_TABLES,
  TENANT_MODELS,
} from '../src/index'
import { randomUUID } from 'node:crypto'
import { at, book, createTenant, disconnect, dropTenant, type Tenant } from './fixtures'

describe('cross-tenant reads', () => {
  let alpha: Tenant
  let beta: Tenant
  let betaAppointmentId: string

  beforeAll(async () => {
    alpha = await createTenant('alpha')
    beta = await createTenant('beta')

    const appointment = await withTenant(beta.businessId, async (tx) =>
      book(tx, beta, { startsAt: at(9), endsAt: at(10) }),
    )
    betaAppointmentId = appointment.id
  })

  afterAll(async () => {
    await dropTenant(alpha.businessId)
    await dropTenant(beta.businessId)
    await disconnect()
  })

  it("business A reading business B's appointment by id gets not-found, not forbidden", async () => {
    const found = await withTenant(alpha.businessId, async (tx) =>
      tx.appointment.findUnique({ where: { id: betaAppointmentId } }),
    )

    // A 403 would confirm the row exists. There is nothing to distinguish this result
    // from an id that was never issued, which is the entire requirement.
    expect(found).toBeNull()
  })

  it('the throwing variant raises P2025, the same error a nonexistent id raises', async () => {
    const realId = withTenant(alpha.businessId, async (tx) =>
      tx.appointment.findUniqueOrThrow({ where: { id: betaAppointmentId } }),
    )
    const madeUpId = withTenant(alpha.businessId, async (tx) =>
      tx.appointment.findUniqueOrThrow({ where: { id: randomUUID() } }),
    )

    await expect(realId).rejects.toSatisfy(isNotFound)
    await expect(madeUpId).rejects.toSatisfy(isNotFound)
  })

  it("business A cannot update or delete business B's appointment", async () => {
    await withTenant(alpha.businessId, async (tx) => {
      const updated = await tx.appointment.updateMany({
        where: { id: betaAppointmentId },
        data: { notes: 'tampered' },
      })
      const deleted = await tx.appointment.deleteMany({ where: { id: betaAppointmentId } })

      expect(updated.count).toBe(0)
      expect(deleted.count).toBe(0)
    })

    const survivor = await withTenant(beta.businessId, async (tx) =>
      tx.appointment.findUnique({ where: { id: betaAppointmentId } }),
    )
    expect(survivor?.notes).toBeNull()
  })

  it("business A cannot insert a row carrying business B's id", async () => {
    // RLS WITH CHECK, not USING. Without it, filtering reads while permitting writes
    // would let one tenant plant rows in another's calendar.
    const attempt = withTenant(alpha.businessId, async (tx) =>
      tx.customer.create({
        data: { businessId: beta.businessId, name: 'Planted', phone: '+919900000001' },
      }),
    )

    await expect(attempt).rejects.toThrow()
  })

  it("business A cannot see business B's business row", async () => {
    const found = await withTenant(alpha.businessId, async (tx) =>
      tx.business.findUnique({ where: { id: beta.businessId } }),
    )
    expect(found).toBeNull()
  })
})

describe('the tenant guard', () => {
  afterAll(async () => {
    await disconnect()
  })

  it('throws when a tenant model is queried outside withTenant', async () => {
    await expect(prisma.appointment.findMany()).rejects.toBeInstanceOf(TenantScopeError)
  })

  it('names the model and the operation in the message', async () => {
    const error = await prisma.customer
      .findFirst()
      .then(() => undefined)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(TenantScopeError)
    expect((error as TenantScopeError).model).toBe('Customer')
    expect((error as TenantScopeError).operation).toBe('findFirst')
    expect((error as Error).message).toContain('withTenant')
  })

  it('throws for writes as well as reads', async () => {
    await expect(
      prisma.staff.create({ data: { businessId: randomUUID(), name: 'Nobody' } }),
    ).rejects.toBeInstanceOf(TenantScopeError)
  })

  it('guards every model listed as tenant-owned', async () => {
    // Reading each one unscoped must throw. A model added to the schema but forgotten
    // in TENANT_MODELS is the failure this is here to catch.
    for (const model of TENANT_MODELS) {
      const delegate = (prisma as unknown as Record<string, { findFirst: () => Promise<unknown> }>)[
        model.charAt(0).toLowerCase() + model.slice(1)
      ]
      expect(delegate, `no delegate for ${model}`).toBeDefined()
      await expect(delegate?.findFirst(), model).rejects.toBeInstanceOf(TenantScopeError)
    }
  })

  it('does not guard identity tables', async () => {
    await expect(prisma.user.findFirst()).resolves.not.toThrow()
    await expect(prisma.session.findFirst()).resolves.not.toThrow()
  })

  it('reports the open scope', async () => {
    expect(hasTenantScope()).toBe(false)
    expect(currentBusinessId()).toBeUndefined()

    const tenant = await createTenant('scope')
    try {
      await withTenant(tenant.businessId, async () => {
        expect(hasTenantScope()).toBe(true)
        expect(currentBusinessId()).toBe(tenant.businessId)
      })
    } finally {
      await dropTenant(tenant.businessId)
    }
  })

  it('rejects a business id that is not a uuid before it reaches set_config', async () => {
    await expect(
      withTenant("'; DROP TABLE appointments; --", async () => 1),
    ).rejects.toBeInstanceOf(InvalidBusinessIdError)
  })
})

describe('nested scopes', () => {
  let tenant: Tenant

  beforeAll(async () => {
    tenant = await createTenant('nest')
  })

  afterAll(async () => {
    await dropTenant(tenant.businessId)
    await disconnect()
  })

  it('re-enters the same transaction for the same business', async () => {
    const result = await withTenant(tenant.businessId, async (outer) => {
      const created = await outer.staff.create({
        data: { businessId: tenant.businessId, name: 'Nested' },
      })

      // Same transaction: the row is visible before any commit.
      return withTenant(tenant.businessId, async (inner) =>
        inner.staff.findUnique({ where: { id: created.id } }),
      )
    })

    expect(result?.name).toBe('Nested')
  })

  it('refuses to nest a different business', async () => {
    const attempt = withTenant(tenant.businessId, async () =>
      withTenant(randomUUID(), async () => 'unreachable'),
    )

    await expect(attempt).rejects.toBeInstanceOf(TenantScopeConflictError)
  })
})

describe('the identity scope', () => {
  afterAll(async () => {
    await disconnect()
  })

  it('lets a user read their own memberships and nothing else', async () => {
    const tenant = await createTenant('identity')
    const userId = randomUUID()

    try {
      await prisma.user.create({
        data: { id: userId, email: `identity-${userId}@example.test` },
      })
      await withTenant(tenant.businessId, async (tx) => {
        await tx.membership.create({
          data: { userId, businessId: tenant.businessId, role: 'owner' },
        })
      })

      const memberships = await withUser(userId, async (tx) =>
        tx.membership.findMany({ include: { business: true } }),
      )

      expect(memberships).toHaveLength(1)
      expect(memberships[0]?.business.id).toBe(tenant.businessId)

      // A user scope is not a tenant scope. Appointments stay out of reach.
      await expect(
        withUser(userId, async (tx) => tx.appointment.findMany()),
      ).rejects.toBeInstanceOf(TenantScopeError)
    } finally {
      await dropTenant(tenant.businessId)
      await prisma.user.deleteMany({ where: { id: userId } })
    }
  })

  it("does not expose another user's memberships", async () => {
    const tenant = await createTenant('identity2')
    const memberId = randomUUID()
    const strangerId = randomUUID()

    try {
      await prisma.user.createMany({
        data: [
          { id: memberId, email: `member-${memberId}@example.test` },
          { id: strangerId, email: `stranger-${strangerId}@example.test` },
        ],
      })
      await withTenant(tenant.businessId, async (tx) => {
        await tx.membership.create({
          data: { userId: memberId, businessId: tenant.businessId, role: 'owner' },
        })
      })

      const seen = await withUser(strangerId, async (tx) => tx.membership.findMany())
      expect(seen).toHaveLength(0)
    } finally {
      await dropTenant(tenant.businessId)
      await prisma.user.deleteMany({ where: { id: { in: [memberId, strangerId] } } })
    }
  })
})

describe('RLS coverage', () => {
  afterAll(async () => {
    await disconnect()
  })

  it('every table in TENANT_TABLES has RLS enabled and FORCEd in the database', async () => {
    const rows = await prisma.$queryRaw<{ relname: string; rls: boolean; forced: boolean }[]>`
      SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
    `

    const byName = new Map(rows.map((row) => [row.relname, row]))

    for (const table of Object.values(TENANT_TABLES)) {
      const row = byName.get(table)
      expect(row, `${table} is missing from the database`).toBeDefined()
      // Without FORCE, the role that owns the table ignores the policy entirely.
      expect(row?.rls, `${table} has no RLS`).toBe(true)
      expect(row?.forced, `${table} does not FORCE RLS`).toBe(true)
    }
  })

  it('the application role is not a superuser and does not bypass RLS', async () => {
    const rows = await prisma.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean }[]>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `

    expect(rows[0]?.rolsuper, 'the runtime connection is a superuser; RLS is decorative').toBe(
      false,
    )
    expect(rows[0]?.rolbypassrls).toBe(false)
  })
})
