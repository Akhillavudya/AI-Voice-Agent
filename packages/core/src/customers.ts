/**
 * `find_customer` and `upsert_customer` — MASTER-PLAN 5.2.
 *
 * `find_customer` runs on caller ID at the top of nearly every call, so what it returns
 * shapes the first sentence the agent says. Getting it wrong in the confident direction
 * — greeting a stranger by the name of whoever last used that number — is worse than
 * getting nothing, so this module returns a match or `null` and never a guess.
 */

import { NotFoundError } from './errors'
import { assertE164 } from './phone'
import type {
  AppointmentRepository,
  AppointmentRow,
  AuditRepository,
  Clock,
  CustomerRepository,
  CustomerRow,
} from './ports'
import { attempt, type Result } from './result'
import type { E164 } from './types'

export type CustomerDeps = {
  readonly customers: CustomerRepository
  readonly appointments: AppointmentRepository
  readonly clock: Clock
  readonly audit: AuditRepository
}

export interface CustomerHistory {
  readonly customer: CustomerRow
  /** Most recent completed or past visit, if any. Feeds "good to hear from you again". */
  readonly lastVisitAt: Date | null
  /** Bookings still ahead of them. The agent needs these before it offers a new one. */
  readonly upcoming: readonly AppointmentRow[]
  readonly totalVisits: number
}

/**
 * Looks a caller up by the number they are calling from.
 *
 * Returns `null` rather than an error when nobody matches — a new caller is the normal
 * case, not a failure, and an error code would push the agent onto the failure ladder
 * for something that happens forty times a day.
 */
export async function findCustomerByPhone(
  deps: Pick<CustomerDeps, 'customers' | 'appointments' | 'clock'>,
  businessId: string,
  phone: string,
): Promise<Result<CustomerHistory | null>> {
  return attempt(async () => {
    const e164 = assertE164('phone', phone)
    const customer = await deps.customers.findByPhone(businessId, e164)
    if (customer === null) return null

    return loadHistory(deps, businessId, customer)
  })
}

export async function getCustomerHistory(
  deps: Pick<CustomerDeps, 'customers' | 'appointments' | 'clock'>,
  businessId: string,
  customerId: string,
): Promise<Result<CustomerHistory>> {
  return attempt(async () => {
    const customer = await deps.customers.findById(businessId, customerId)
    if (customer === null) throw new NotFoundError('customer', customerId)
    return loadHistory(deps, businessId, customer)
  })
}

async function loadHistory(
  deps: Pick<CustomerDeps, 'appointments' | 'clock'>,
  businessId: string,
  customer: CustomerRow,
): Promise<CustomerHistory> {
  const now = deps.clock.now()
  const page = await deps.appointments.listForCustomer(businessId, customer.id, { limit: 50 })

  const upcoming: AppointmentRow[] = []
  let lastVisitAt: Date | null = null
  let totalVisits = 0

  for (const appointment of page.items) {
    const isActive = appointment.status === 'scheduled' || appointment.status === 'confirmed'

    if (isActive && appointment.startsAt.getTime() > now.getTime()) {
      upcoming.push(appointment)
      continue
    }
    // A no-show is not a visit. Counting it would let the agent say "welcome back" to
    // someone who has never actually walked in.
    if (appointment.status === 'completed') {
      totalVisits += 1
      if (lastVisitAt === null || appointment.startsAt > lastVisitAt) {
        lastVisitAt = appointment.startsAt
      }
    }
  }

  upcoming.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
  return { customer, lastVisitAt, upcoming, totalVisits }
}

/* ------------------------------------------------------------------ upsert */

export interface UpsertCustomerInput {
  readonly phone: string
  readonly name?: string | null
  readonly email?: string | null
  readonly notes?: string | null
}

export interface UpsertCustomerData {
  readonly customer: CustomerRow
  readonly created: boolean
}

/**
 * Creates a customer, or fills in blanks on an existing one.
 *
 * **Never overwrites a field that already has a value.** The input here is a speech
 * transcript: "Rita" and "Gita" sound identical on an Indian mobile line, and silently
 * replacing the name on a five-year-old customer record with a mishearing is a data
 * loss nobody will ever notice happened. Filling an empty field is safe; replacing a
 * full one is a merge decision, and merges belong to a human on the dashboard.
 */
export async function upsertCustomer(
  deps: Pick<CustomerDeps, 'customers' | 'audit'>,
  businessId: string,
  input: UpsertCustomerInput,
): Promise<Result<UpsertCustomerData>> {
  return attempt(async () => {
    const phone = assertE164('phone', input.phone)
    const existing = await deps.customers.findByPhone(businessId, phone)

    if (existing === null) {
      const customer = await deps.customers.insert(businessId, {
        phone,
        name: input.name ?? null,
        email: input.email ?? null,
        notes: input.notes ?? null,
      })
      await deps.audit.record(businessId, {
        action: 'customer.created',
        entity: 'customer',
        entityId: customer.id,
        actorUserId: null,
        after: { id: customer.id, phone: customer.phone, name: customer.name },
      })
      return { customer, created: true }
    }

    const fill: { name?: string | null; email?: string | null; notes?: string | null } = {}
    if (existing.name === null && (input.name ?? null) !== null) fill.name = input.name ?? null
    if (existing.email === null && (input.email ?? null) !== null) fill.email = input.email ?? null
    if (existing.notes === null && (input.notes ?? null) !== null) fill.notes = input.notes ?? null

    if (Object.keys(fill).length === 0) return { customer: existing, created: false }

    const customer = await deps.customers.update(businessId, existing.id, fill)
    await deps.audit.record(businessId, {
      action: 'customer.updated',
      entity: 'customer',
      entityId: customer.id,
      actorUserId: null,
      before: { name: existing.name, email: existing.email },
      after: { name: customer.name, email: customer.email },
    })
    return { customer, created: false }
  })
}

/** True when the agent should greet by name rather than asking who is calling. */
export function isKnownCaller(history: CustomerHistory | null): history is CustomerHistory {
  return history !== null && history.customer.name !== null
}

export type { E164 }
