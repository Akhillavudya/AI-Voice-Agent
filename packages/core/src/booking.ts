/**
 * `book_appointment`, `reschedule_appointment`, `cancel_appointment` — MASTER-PLAN 5.4.
 *
 * Each is one transaction. Each of the two that need a time consumes a hold inside it.
 * Each catches the exclusion violation and returns `SLOT_TAKEN`. Each writes an audit
 * log. Nothing here checks whether the slot is free before inserting: a check-then-
 * insert is a race, and MASTER-PLAN 4.3 is explicit that the database constraint is the
 * final arbiter. This module's job is to ask, and to translate the answer into
 * something a receptionist could say out loud.
 *
 * All three return `Result<T>` rather than throwing, because every failure on a phone
 * call has a script and a script needs a code (5.7). The one that matters most is
 * `SLOT_TAKEN` and it is `retryable: false` on purpose: retrying the same slot fails
 * identically, so the agent's instruction is to apologise, call `check_availability`
 * again, and offer new times — never to retry.
 */

import { AlreadyCancelledError, NotCancellableError, NotFoundError, SlotTakenError } from './errors'
import { consumeHold } from './holds'
import { isSlotConflict } from './ports'
import type {
  AppointmentRepository,
  AppointmentRow,
  AuditRepository,
  Clock,
  CustomerRepository,
  HoldRepository,
  UnitOfWork,
} from './ports'
import { attempt, type Result } from './result'
import type { AppointmentSource, AppointmentStatus, E164 } from './types'

/** Statuses that can still be moved or cancelled. Completed and no-show are history. */
const MUTABLE_STATUSES: readonly AppointmentStatus[] = ['scheduled', 'confirmed']

export type BookingDeps = {
  readonly unitOfWork: UnitOfWork
  readonly appointments: AppointmentRepository
  readonly holds: HoldRepository
  readonly customers: CustomerRepository
  readonly audit: AuditRepository
  readonly clock: Clock
}

/* -------------------------------------------------------------------- book */

export interface BookAppointmentInput {
  /** The opaque token from `check_availability`. Never a row id. */
  readonly holdToken: string
  readonly customerPhone: E164
  readonly customerName?: string | null
  readonly customerEmail?: string | null
  readonly notes?: string | null
  readonly callId?: string | null
  readonly source?: AppointmentSource
  /**
   * MASTER-PLAN 5.5 rule 4. The executor refuses the tool call without it, and it is
   * required here too so a second caller into this function cannot skip the check.
   */
  readonly confirmedByCaller: true
}

export interface BookAppointmentData {
  readonly appointment: AppointmentRow
  readonly customerId: string
  /** True when this call created the customer rather than matching an existing one. */
  readonly customerCreated: boolean
}

/**
 * MASTER-PLAN 5.4 step 4, in order: lock the hold, upsert the customer, insert the
 * appointment, mark the hold consumed and release the call's others, write the audit
 * log. All inside one transaction.
 *
 * The order is not arbitrary. The hold is locked *first* so that two concurrent
 * bookings of the same token serialise on that row rather than both reaching the
 * appointment insert; and the appointment is inserted *before* the hold is marked
 * consumed, so a failure at the constraint rolls the consumption back and leaves the
 * hold usable for the retry that the caller is about to be offered.
 */
export async function bookAppointment(
  deps: BookingDeps,
  businessId: string,
  input: BookAppointmentInput,
): Promise<Result<BookAppointmentData>> {
  return attempt(async () =>
    deps.unitOfWork.run(businessId, async () => {
      const hold = await consumeHold(deps, businessId, {
        token: input.holdToken,
        callId: input.callId ?? null,
        releaseSiblings: true,
      })

      const existing = await deps.customers.findByPhone(businessId, input.customerPhone)
      const customer =
        existing ??
        (await deps.customers.insert(businessId, {
          phone: input.customerPhone,
          name: input.customerName ?? null,
          email: input.customerEmail ?? null,
        }))

      // A returning caller who gives a name we do not have gets it recorded. A caller
      // who gives a different name does not overwrite the one on file — that is a merge
      // decision for a human, not for a speech-to-text transcript.
      if (existing !== null && existing.name === null && (input.customerName ?? null) !== null) {
        await deps.customers.update(businessId, existing.id, { name: input.customerName ?? null })
      }

      const appointment = await insertOrSlotTaken(deps, businessId, {
        customerId: customer.id,
        serviceId: hold.serviceId,
        staffId: hold.staffId,
        startsAt: hold.startsAt,
        endsAt: hold.endsAt,
        source: input.source ?? 'ai_call',
        notes: input.notes ?? null,
        callId: input.callId ?? null,
      })

      await deps.audit.record(businessId, {
        action: 'appointment.booked',
        entity: 'appointment',
        entityId: appointment.id,
        actorUserId: null,
        after: auditView(appointment),
      })

      return {
        appointment,
        customerId: customer.id,
        customerCreated: existing === null,
      }
    }),
  )
}

/* -------------------------------------------------------------- reschedule */

export interface RescheduleAppointmentInput {
  readonly appointmentId: string
  /** A fresh hold on the new time, from a second `check_availability`. */
  readonly holdToken: string
  readonly callId?: string | null
  readonly reason?: string | null
  readonly confirmedByCaller: true
}

export interface RescheduleAppointmentData {
  readonly appointment: AppointmentRow
  readonly previous: { readonly startsAt: Date; readonly endsAt: Date; readonly staffId: string }
}

/**
 * Moves an appointment onto a held slot.
 *
 * The appointment is *updated*, not cancelled and re-created. Two reasons: the id the
 * caller may already have been given in a confirmation SMS stays valid, and the
 * exclusion constraint sees a single row move rather than briefly seeing two, which
 * would make moving an appointment forward by fifteen minutes conflict with itself.
 */
export async function rescheduleAppointment(
  deps: BookingDeps,
  businessId: string,
  input: RescheduleAppointmentInput,
): Promise<Result<RescheduleAppointmentData>> {
  return attempt(async () =>
    deps.unitOfWork.run(businessId, async () => {
      const current = await deps.appointments.findById(businessId, input.appointmentId)
      if (current === null) throw new NotFoundError('appointment', input.appointmentId)
      assertMutable(current)

      const hold = await consumeHold(deps, businessId, {
        token: input.holdToken,
        callId: input.callId ?? null,
        releaseSiblings: true,
      })

      let moved: AppointmentRow
      try {
        moved = await deps.appointments.reschedule(businessId, current.id, {
          staffId: hold.staffId,
          serviceId: hold.serviceId,
          startsAt: hold.startsAt,
          endsAt: hold.endsAt,
        })
      } catch (error: unknown) {
        if (isSlotConflict(error)) throw new SlotTakenError()
        throw error
      }

      await deps.audit.record(businessId, {
        action: 'appointment.rescheduled',
        entity: 'appointment',
        entityId: moved.id,
        actorUserId: null,
        before: auditView(current),
        after: auditView(moved),
      })

      return {
        appointment: moved,
        previous: {
          startsAt: current.startsAt,
          endsAt: current.endsAt,
          staffId: current.staffId,
        },
      }
    }),
  )
}

/* ------------------------------------------------------------------ cancel */

export interface CancelAppointmentInput {
  readonly appointmentId: string
  readonly reason?: string | null
  readonly callId?: string | null
  readonly confirmedByCaller: true
}

export interface CancelAppointmentData {
  readonly appointment: AppointmentRow
}

/**
 * Cancels an appointment.
 *
 * Sets the status rather than deleting the row: MASTER-PLAN 4.3 generates
 * `active_range` as NULL for cancelled and no-show rows, so the slot frees itself the
 * instant the status changes, while the history — who booked what and then cancelled —
 * survives for the dashboard and the audit trail.
 *
 * Cancelling an already-cancelled appointment is an error rather than a silent success,
 * because the agent needs to know it should say "that was already cancelled" instead of
 * "done, I've cancelled that for you" — the second is a lie the caller will act on.
 */
export async function cancelAppointment(
  deps: BookingDeps,
  businessId: string,
  input: CancelAppointmentInput,
): Promise<Result<CancelAppointmentData>> {
  return attempt(async () =>
    deps.unitOfWork.run(businessId, async () => {
      const current = await deps.appointments.findById(businessId, input.appointmentId)
      if (current === null) throw new NotFoundError('appointment', input.appointmentId)

      if (current.status === 'cancelled') throw new AlreadyCancelledError()
      assertMutable(current)

      const cancelled = await deps.appointments.cancel(
        businessId,
        current.id,
        deps.clock.now(),
        input.reason ?? null,
      )

      await deps.audit.record(businessId, {
        action: 'appointment.cancelled',
        entity: 'appointment',
        entityId: cancelled.id,
        actorUserId: null,
        before: auditView(current),
        after: auditView(cancelled),
      })

      return { appointment: cancelled }
    }),
  )
}

/* ----------------------------------------------------------------- shared */

async function insertOrSlotTaken(
  deps: Pick<BookingDeps, 'appointments'>,
  businessId: string,
  appointment: Parameters<AppointmentRepository['insert']>[1],
): Promise<AppointmentRow> {
  try {
    return await deps.appointments.insert(businessId, appointment)
  } catch (error: unknown) {
    // 23P01. Someone else's transaction committed first. The hold protected us from
    // another *hold*, not from a booking made straight from the dashboard while the
    // caller was still talking (MASTER-PLAN 4.3, last paragraph).
    if (isSlotConflict(error)) throw new SlotTakenError()
    throw error
  }
}

function assertMutable(appointment: AppointmentRow): void {
  if (appointment.status === 'cancelled') throw new AlreadyCancelledError()
  if (!MUTABLE_STATUSES.includes(appointment.status)) {
    throw new NotCancellableError(appointment.status)
  }
}

/**
 * What goes in the `before`/`after` of an audit row.
 *
 * Deliberately not the whole row. An audit log is read by support staff and exported on
 * request under DPDP; it records what changed about the *booking*, and the customer's
 * name and notes belong to the customer record, not to a hundred copies of it.
 */
function auditView(appointment: AppointmentRow): Record<string, unknown> {
  return {
    id: appointment.id,
    customerId: appointment.customerId,
    serviceId: appointment.serviceId,
    staffId: appointment.staffId,
    startsAt: appointment.startsAt.toISOString(),
    endsAt: appointment.endsAt.toISOString(),
    status: appointment.status,
    source: appointment.source,
    callId: appointment.callId,
    cancelledAt: appointment.cancelledAt?.toISOString() ?? null,
    cancellationReason: appointment.cancellationReason,
  }
}
