/**
 * `HoldRepository`, `AppointmentRepository`, `CustomerRepository`, `LeadRepository`.
 *
 * The booking path. Two details here are load-bearing and neither is Prisma-idiomatic:
 *
 *   - **`findByTokenForUpdate` is raw SQL**, because Prisma has no `SELECT ... FOR
 *     UPDATE`. Without the row lock, two concurrent `book_appointment` calls carrying the
 *     same token both read `consumed_at IS NULL` and both proceed. The appointment
 *     exclusion constraint would still hold the line — but the second caller would get
 *     SLOT_TAKEN for a slot they legitimately held, which reads to them as the system
 *     losing their booking (MASTER-PLAN 5.4 step 4a).
 *   - **Nothing checks for an overlap before inserting.** A check-then-insert is a race.
 *     The constraint decides, and `mappingConflicts` turns its 23P01 into the
 *     `SlotConflict` core knows how to talk about.
 */

import type {
  AppointmentRepository,
  AppointmentRow,
  AppointmentStatus,
  CustomerRepository,
  CustomerRow,
  E164,
  HoldRepository,
  HoldRow,
  LeadRepository,
  LeadRow,
  LeadStatus,
  NewAppointment,
  NewHold,
  NewLead,
  Page,
  PageRequest,
} from '@nova/core'
import { withTenant } from '../tenant'
import { mappingConflicts, scoped, type RepositoryOptions } from './common'

const DEFAULT_PAGE = 25

/* ------------------------------------------------------------------- holds */

export function holdRepository(options: RepositoryOptions = {}): HoldRepository {
  return {
    async insert(businessId: string, hold: NewHold): Promise<HoldRow> {
      return scoped(businessId, options, async (tx) =>
        mappingConflicts(async () =>
          tx.slotHold.create({
            data: {
              businessId,
              staffId: hold.staffId,
              serviceId: hold.serviceId,
              callId: hold.callId,
              token: hold.token,
              startsAt: hold.startsAt,
              endsAt: hold.endsAt,
              expiresAt: hold.expiresAt,
            },
            select: HOLD_SELECT,
          }),
        ),
      )
    },

    async findByTokenForUpdate(businessId: string, token: string): Promise<HoldRow | null> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.$queryRaw<
          {
            id: string
            business_id: string
            staff_id: string
            service_id: string
            call_id: string | null
            token: string
            starts_at: Date
            ends_at: Date
            expires_at: Date
            consumed_at: Date | null
          }[]
        >`
          SELECT id, business_id, staff_id, service_id, call_id, token,
                 starts_at, ends_at, expires_at, consumed_at
          FROM slot_holds
          WHERE business_id = ${businessId}::uuid AND token = ${token}
          FOR UPDATE
        `
        const row = rows[0]
        if (row === undefined) return null
        return {
          id: row.id,
          businessId: row.business_id,
          staffId: row.staff_id,
          serviceId: row.service_id,
          callId: row.call_id,
          token: row.token,
          startsAt: row.starts_at,
          endsAt: row.ends_at,
          expiresAt: row.expires_at,
          consumedAt: row.consumed_at,
        }
      })
    },

    /**
     * Stamps `consumed_at`, and returns false if another transaction got there first.
     *
     * The `consumedAt: null` in the WHERE clause is the second half of the lock: with the
     * row lock held it can never lose, and without one it is still a compare-and-set
     * rather than a blind write.
     */
    async markConsumed(businessId: string, holdId: string, at: Date): Promise<boolean> {
      return scoped(businessId, options, async (tx) => {
        const result = await tx.slotHold.updateMany({
          where: { id: holdId, businessId, consumedAt: null },
          data: { consumedAt: at },
        })
        return result.count === 1
      })
    },

    async deleteForCall(
      businessId: string,
      callId: string,
      exceptHoldId?: string,
    ): Promise<number> {
      return scoped(businessId, options, async (tx) => {
        const result = await tx.slotHold.deleteMany({
          where: {
            businessId,
            callId,
            consumedAt: null,
            ...(exceptHoldId === undefined ? {} : { id: { not: exceptHoldId } }),
          },
        })
        return result.count
      })
    },

    /**
     * The platform sweeper. The one method without a leading `businessId`.
     *
     * Unscoped when no tenant is given: the janitor is not acting for anybody, and making
     * it enumerate every business first would be slower and no safer. It runs under a
     * role permitted to see every tenant precisely so it can clean up after them.
     */
    async deleteExpired(
      before: Date,
      sweep: { businessId?: string; limit?: number } = {},
    ): Promise<number> {
      const limit = sweep.limit ?? 500
      if (sweep.businessId !== undefined) {
        return scoped(sweep.businessId, options, async (tx) => {
          const result = await tx.$executeRaw`
            DELETE FROM slot_holds WHERE id IN (
              SELECT id FROM slot_holds
              WHERE business_id = ${sweep.businessId}::uuid
                AND consumed_at IS NULL AND expires_at < ${before}
              LIMIT ${limit}
            )
          `
          return result
        })
      }
      const { prisma } = await import('../client')
      return prisma.$executeRaw`
        DELETE FROM slot_holds WHERE id IN (
          SELECT id FROM slot_holds
          WHERE consumed_at IS NULL AND expires_at < ${before}
          LIMIT ${limit}
        )
      `
    },
  }
}

const HOLD_SELECT = {
  id: true,
  businessId: true,
  staffId: true,
  serviceId: true,
  callId: true,
  token: true,
  startsAt: true,
  endsAt: true,
  expiresAt: true,
  consumedAt: true,
} as const

/* ------------------------------------------------------------ appointments */

const APPOINTMENT_SELECT = {
  id: true,
  businessId: true,
  customerId: true,
  serviceId: true,
  staffId: true,
  startsAt: true,
  endsAt: true,
  status: true,
  source: true,
  notes: true,
  callId: true,
  cancelledAt: true,
  cancellationReason: true,
} as const

export function appointmentRepository(
  options: RepositoryOptions = {},
): AppointmentRepository {
  return {
    async insert(businessId: string, appointment: NewAppointment): Promise<AppointmentRow> {
      return scoped(businessId, options, async (tx) =>
        mappingConflicts(async () =>
          tx.appointment.create({
            data: {
              businessId,
              customerId: appointment.customerId,
              serviceId: appointment.serviceId,
              staffId: appointment.staffId,
              startsAt: appointment.startsAt,
              endsAt: appointment.endsAt,
              source: appointment.source,
              notes: appointment.notes ?? null,
              callId: appointment.callId ?? null,
            },
            select: APPOINTMENT_SELECT,
          }),
        ),
      )
    },

    async findById(businessId: string, appointmentId: string): Promise<AppointmentRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.appointment.findFirst({
          where: { id: appointmentId, businessId },
          select: APPOINTMENT_SELECT,
        }),
      )
    },

    async reschedule(
      businessId: string,
      appointmentId: string,
      to: {
        readonly staffId: string
        readonly serviceId: string
        readonly startsAt: Date
        readonly endsAt: Date
      },
    ): Promise<AppointmentRow> {
      return scoped(businessId, options, async (tx) =>
        mappingConflicts(async () =>
          tx.appointment.update({
            where: { id: appointmentId },
            data: {
              staffId: to.staffId,
              serviceId: to.serviceId,
              startsAt: to.startsAt,
              endsAt: to.endsAt,
            },
            select: APPOINTMENT_SELECT,
          }),
        ),
      )
    },

    /** Cancelling nulls the generated `active_range`, which frees the slot immediately. */
    async cancel(
      businessId: string,
      appointmentId: string,
      at: Date,
      reason: string | null,
    ): Promise<AppointmentRow> {
      return scoped(businessId, options, async (tx) =>
        tx.appointment.update({
          where: { id: appointmentId },
          data: { status: 'cancelled', cancelledAt: at, cancellationReason: reason },
          select: APPOINTMENT_SELECT,
        }),
      )
    },

    async listForCustomer(
      businessId: string,
      customerId: string,
      list: { readonly from?: Date; readonly statuses?: readonly AppointmentStatus[] } & PageRequest = {},
    ): Promise<Page<AppointmentRow>> {
      const limit = list.limit ?? DEFAULT_PAGE
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.appointment.findMany({
          where: {
            businessId,
            customerId,
            ...(list.from === undefined ? {} : { startsAt: { gte: list.from } }),
            ...(list.statuses === undefined ? {} : { status: { in: [...list.statuses] } }),
            ...(list.cursor === undefined || list.cursor === null
              ? {}
              : { id: { gt: list.cursor } }),
          },
          select: APPOINTMENT_SELECT,
          orderBy: { startsAt: 'desc' },
          take: limit + 1,
        })
        const items = rows.slice(0, limit)
        return {
          items,
          nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
        }
      })
    },
  }
}

/* --------------------------------------------------------------- customers */

const CUSTOMER_SELECT = {
  id: true,
  businessId: true,
  name: true,
  phone: true,
  email: true,
  notes: true,
  tags: true,
  consentRecording: true,
  consentMarketing: true,
  createdAt: true,
} as const

export function customerRepository(options: RepositoryOptions = {}): CustomerRepository {
  return {
    async findByPhone(businessId: string, phone: E164): Promise<CustomerRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.customer.findFirst({
          where: { businessId, phone, erasedAt: null },
          select: CUSTOMER_SELECT,
        }),
      )
    },

    async findById(businessId: string, customerId: string): Promise<CustomerRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.customer.findFirst({
          where: { id: customerId, businessId, erasedAt: null },
          select: CUSTOMER_SELECT,
        }),
      )
    },

    async insert(
      businessId: string,
      data: {
        readonly phone: E164
        readonly name?: string | null
        readonly email?: string | null
        readonly notes?: string | null
      },
    ): Promise<CustomerRow> {
      return scoped(businessId, options, async (tx) =>
        tx.customer.create({
          data: {
            businessId,
            phone: data.phone,
            name: data.name ?? null,
            email: data.email ?? null,
            notes: data.notes ?? null,
          },
          select: CUSTOMER_SELECT,
        }),
      )
    },

    async update(
      businessId: string,
      customerId: string,
      data: {
        readonly name?: string | null
        readonly email?: string | null
        readonly notes?: string | null
        readonly tags?: readonly string[]
      },
    ): Promise<CustomerRow> {
      return scoped(businessId, options, async (tx) =>
        tx.customer.update({
          where: { id: customerId },
          data: {
            ...(data.name === undefined ? {} : { name: data.name }),
            ...(data.email === undefined ? {} : { email: data.email }),
            ...(data.notes === undefined ? {} : { notes: data.notes }),
            ...(data.tags === undefined ? {} : { tags: [...data.tags] }),
          },
          select: CUSTOMER_SELECT,
        }),
      )
    },
  }
}

/* ------------------------------------------------------------------- leads */

const LEAD_SELECT = {
  id: true,
  businessId: true,
  callId: true,
  customerId: true,
  name: true,
  phone: true,
  email: true,
  interest: true,
  preferredTime: true,
  source: true,
  status: true,
  notes: true,
  valueMinor: true,
  createdAt: true,
} as const

export function leadRepository(options: RepositoryOptions = {}): LeadRepository {
  return {
    async insert(businessId: string, lead: NewLead): Promise<LeadRow> {
      return scoped(businessId, options, async (tx) =>
        tx.lead.create({
          data: {
            businessId,
            callId: lead.callId ?? null,
            customerId: lead.customerId ?? null,
            name: lead.name,
            phone: lead.phone,
            email: lead.email ?? null,
            interest: lead.interest,
            preferredTime: lead.preferredTime ?? null,
            source: lead.source ?? 'ai_call',
            notes: lead.notes ?? null,
            valueMinor: lead.valueMinor ?? null,
          },
          select: LEAD_SELECT,
        }),
      )
    },

    async findById(businessId: string, leadId: string): Promise<LeadRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.lead.findFirst({ where: { id: leadId, businessId }, select: LEAD_SELECT }),
      )
    },

    async findRecentByPhone(
      businessId: string,
      phone: E164,
      since: Date,
    ): Promise<LeadRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.lead.findFirst({
          where: { businessId, phone, createdAt: { gte: since } },
          select: LEAD_SELECT,
          orderBy: { createdAt: 'desc' },
        }),
      )
    },

    async updateStatus(businessId: string, leadId: string, status: LeadStatus): Promise<LeadRow> {
      return scoped(businessId, options, async (tx) =>
        tx.lead.update({ where: { id: leadId }, data: { status }, select: LEAD_SELECT }),
      )
    },

    async list(
      businessId: string,
      list: { readonly status?: LeadStatus } & PageRequest = {},
    ): Promise<Page<LeadRow>> {
      const limit = list.limit ?? DEFAULT_PAGE
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.lead.findMany({
          where: {
            businessId,
            ...(list.status === undefined ? {} : { status: list.status }),
            ...(list.cursor === undefined || list.cursor === null
              ? {}
              : { id: { gt: list.cursor } }),
          },
          select: LEAD_SELECT,
          orderBy: { createdAt: 'desc' },
          take: limit + 1,
        })
        const items = rows.slice(0, limit)
        return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null }
      })
    },
  }
}

export { withTenant }
