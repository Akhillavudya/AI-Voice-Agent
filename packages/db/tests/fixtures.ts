/**
 * Test fixtures: a throwaway tenant, built the same way the application builds one.
 *
 * Every fixture goes through `withTenant`, so if tenant scoping breaks, the fixtures
 * fail to build and the failure is obvious rather than a puzzling assertion later.
 */

import { randomUUID } from 'node:crypto'
import { prisma, withTenant } from '../src/index'
import type { TenantClient } from '../src/index'

export interface Tenant {
  readonly businessId: string
  readonly staffId: string
  readonly staffTwoId: string
  readonly serviceId: string
  readonly customerId: string
}

let counter = 0

/** Creates a complete, minimal tenant. Caller is responsible for `dropTenant`. */
export async function createTenant(label: string): Promise<Tenant> {
  const businessId = randomUUID()
  counter += 1
  const suffix = `${Date.now().toString(36)}-${counter}`

  return withTenant(businessId, async (tx) => {
    await tx.business.create({
      data: {
        id: businessId,
        name: `Test ${label} ${suffix}`,
        slug: `test-${label}-${suffix}`,
        industry: 'gym',
        timezone: 'Asia/Kolkata',
        status: 'active',
      },
    })

    const service = await tx.service.create({
      data: {
        businessId,
        name: 'Personal Training Session',
        priceMinor: 120_000,
        durationMin: 60,
      },
    })

    const staff = await tx.staff.create({ data: { businessId, name: 'Trainer One' } })
    const staffTwo = await tx.staff.create({ data: { businessId, name: 'Trainer Two' } })

    const customer = await tx.customer.create({
      data: { businessId, name: 'Test Customer', phone: `+9199000${suffix.slice(-5)}` },
    })

    return {
      businessId,
      staffId: staff.id,
      staffTwoId: staffTwo.id,
      serviceId: service.id,
      customerId: customer.id,
    }
  })
}

export async function dropTenant(businessId: string): Promise<void> {
  await withTenant(businessId, async (tx) => {
    await tx.business.deleteMany({ where: { id: businessId } })
  })
}

export interface BookingInput {
  readonly startsAt: Date
  readonly endsAt: Date
  readonly staffId?: string
  readonly status?: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show'
}

export async function book(
  tx: TenantClient,
  tenant: Tenant,
  input: BookingInput,
): Promise<{ id: string }> {
  return tx.appointment.create({
    data: {
      businessId: tenant.businessId,
      customerId: tenant.customerId,
      serviceId: tenant.serviceId,
      staffId: input.staffId ?? tenant.staffId,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      status: input.status ?? 'scheduled',
      source: 'dashboard',
    },
    select: { id: true },
  })
}

/** A fixed future instant, so a test never depends on the wall clock crossing a boundary. */
export function at(hour: number, minute = 0): Date {
  return new Date(Date.UTC(2027, 2, 15, hour, minute))
}

export async function disconnect(): Promise<void> {
  await prisma.$disconnect()
}
