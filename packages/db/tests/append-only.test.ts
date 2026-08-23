/**
 * Append-only enforcement on consent_events and audit_logs — DATABASE.md §3.21, §3.22.
 *
 * The document specifies `CREATE RULE ... DO INSTEAD NOTHING`. That rule rewrites the
 * UPDATE and DELETE statements Postgres issues to maintain referential integrity too,
 * which makes the SET NULL foreign keys in the same section unreachable and aborts the
 * parent delete with XX000. Enforcement is by privilege instead — see section 6 of
 * 20260823000100_tenancy_and_constraints. These tests hold that substitution to the
 * same promise: the application cannot rewrite history.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient, prisma, withTenant } from '../src/index'
import type { NovaPrismaClient } from '../src/index'
import { createTenant, disconnect, dropTenant, type Tenant } from './fixtures'

/** The migration owner. Only role in the system that may purge past a retention floor. */
function ownerClient(): NovaPrismaClient {
  const url = process.env['DIRECT_URL']
  if (!url) throw new Error('DIRECT_URL is not set; the owner connection is required here')
  return createClient(url)
}

describe('the application role cannot rewrite an audit trail', () => {
  let tenant: Tenant
  let auditId: string

  beforeAll(async () => {
    tenant = await createTenant('audit')
    const row = await withTenant(tenant.businessId, async (tx) =>
      tx.auditLog.create({
        data: {
          businessId: tenant.businessId,
          action: 'appointment.create',
          entity: 'appointment',
          after: { status: 'scheduled' },
        },
        select: { id: true },
      }),
    )
    auditId = row.id
  })

  afterAll(async () => {
    await dropTenant(tenant.businessId)
    const owner = ownerClient()
    try {
      await owner.$executeRaw`DELETE FROM audit_logs WHERE id = ${auditId}::uuid`
    } finally {
      await owner.$disconnect()
    }
    await disconnect()
  })

  it('may insert', async () => {
    expect(auditId).toBeTruthy()
  })

  it('may not update', async () => {
    const attempt = withTenant(tenant.businessId, async (tx) =>
      tx.auditLog.updateMany({ where: { id: auditId }, data: { action: 'tampered' } }),
    )
    // 42501 insufficient_privilege — not "0 rows matched". The statement never runs.
    await expect(attempt).rejects.toThrow(/permission denied/i)
  })

  it('may not delete', async () => {
    const attempt = withTenant(tenant.businessId, async (tx) =>
      tx.auditLog.deleteMany({ where: { id: auditId } }),
    )
    await expect(attempt).rejects.toThrow(/permission denied/i)
  })

  it('survives the deletion of the business it describes', async () => {
    // ON DELETE SET NULL, not CASCADE: the record that the business existed, and what
    // was done inside it, outlives the business row.
    await dropTenant(tenant.businessId)

    const owner = ownerClient()
    try {
      const rows = await owner.$queryRaw<{ business_id: string | null }[]>`
        SELECT business_id FROM audit_logs WHERE id = ${auditId}::uuid
      `
      expect(rows).toHaveLength(1)
      expect(rows[0]?.business_id).toBeNull()
    } finally {
      await owner.$disconnect()
    }
  })
})

describe('the application role cannot rewrite a consent log', () => {
  let tenant: Tenant
  let consentId: string

  beforeAll(async () => {
    tenant = await createTenant('consent')
    const row = await withTenant(tenant.businessId, async (tx) =>
      tx.consentEvent.create({
        data: {
          businessId: tenant.businessId,
          phone: '+919900000042',
          type: 'ai_disclosure',
          granted: true,
          method: 'voice_verbal',
          noticeTextHash: 'a'.repeat(64),
          noticeVersion: 'greeting/v1',
        },
        select: { id: true },
      }),
    )
    consentId = row.id
  })

  afterAll(async () => {
    // ON DELETE RESTRICT against businesses, so the consent row must go first — and
    // only the owner can remove it.
    const owner = ownerClient()
    try {
      await owner.$executeRaw`DELETE FROM consent_events WHERE id = ${consentId}::uuid`
    } finally {
      await owner.$disconnect()
    }
    await dropTenant(tenant.businessId)
    await disconnect()
  })

  it('may not update a granted flag — a withdrawal is a new row', async () => {
    const attempt = withTenant(tenant.businessId, async (tx) =>
      tx.consentEvent.updateMany({ where: { id: consentId }, data: { granted: false } }),
    )
    await expect(attempt).rejects.toThrow(/permission denied/i)
  })

  it('may not delete', async () => {
    const attempt = withTenant(tenant.businessId, async (tx) =>
      tx.consentEvent.deleteMany({ where: { id: consentId } }),
    )
    await expect(attempt).rejects.toThrow(/permission denied/i)
  })

  it('blocks deletion of a business that has consent events', async () => {
    // RESTRICT. Erasing the consent log by erasing its parent is still erasing it.
    await expect(dropTenant(tenant.businessId)).rejects.toThrow()
  })

  it('holds the privilege revoked on the role the application actually connects as', async () => {
    const rows = await prisma.$queryRaw<{ update_ok: boolean; delete_ok: boolean }[]>`
      SELECT has_table_privilege(current_user, 'consent_events', 'UPDATE') AS update_ok,
             has_table_privilege(current_user, 'consent_events', 'DELETE') AS delete_ok
    `
    expect(rows[0]?.update_ok).toBe(false)
    expect(rows[0]?.delete_ok).toBe(false)
  })
})
