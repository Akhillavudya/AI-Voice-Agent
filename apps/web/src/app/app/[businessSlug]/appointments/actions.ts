'use server'

/**
 * Appointment mutations from the dashboard.
 *
 * Each one goes through `@nova/core` rather than writing rows: a reschedule takes a
 * fresh hold and then moves the appointment onto it, so the exclusion constraint sees
 * exactly what it sees when the agent does the same thing over the phone. A dashboard
 * that wrote `UPDATE appointments SET starts_at = …` directly would be the one path in
 * the product that can double-book.
 *
 * Every action re-checks the caller's membership through `requireBusiness`. The URL
 * segment is not a credential and a server action is a public endpoint.
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import {
  cancelAppointment,
  createHolds,
  isCoreError,
  rescheduleAppointment,
  bookAppointment,
  assertE164,
  wallToInstant,
} from '@nova/core'
import { withTenant } from '@nova/db'
import { actionError, actionOk, assertManage, requireBusiness, type ActionResult } from '@/lib/business'
import { DASHBOARD_HOLD_TTL_MS, coreDeps } from '@/lib/deps'

const rescheduleSchema = z.object({
  businessSlug: z.string().min(1),
  appointmentId: z.string().uuid(),
  /** An ISO instant. The calendar computes it from the drop position. */
  startsAt: z.string().datetime({ offset: true }),
  staffId: z.string().uuid(),
})

const cancelSchema = z.object({
  businessSlug: z.string().min(1),
  appointmentId: z.string().uuid(),
  reason: z.string().trim().max(300).optional(),
})

const createSchema = z.object({
  businessSlug: z.string().min(1),
  serviceId: z.string().uuid(),
  staffId: z.string().uuid(),
  /** Local date and time in the business's timezone; converted here, not in the form. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^\d{2}:\d{2}$/),
  customerName: z.string().trim().min(1).max(120),
  customerPhone: z.string().trim().min(8).max(20),
  notes: z.string().trim().max(500).optional(),
})

const statusSchema = z.object({
  businessSlug: z.string().min(1),
  appointmentId: z.string().uuid(),
  status: z.enum(['scheduled', 'confirmed', 'completed', 'no_show']),
})

function fields(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string' && value.length > 0) out[key] = value
  }
  return out
}

/**
 * Core speaks in codes so the failure ladder can branch on them; an owner reads a
 * sentence. This is the one translation table, and it takes either the `Err` half of a
 * `Result` or a thrown `CoreError`, because both shapes reach these actions.
 */
function messageFor(error: unknown, fallback: string): string {
  const code =
    isCoreError(error) || (typeof error === 'object' && error !== null && 'code' in error)
      ? String((error as { code: unknown }).code)
      : null
  const detail =
    typeof error === 'object' && error !== null && 'message' in error
      ? String((error as { message: unknown }).message)
      : fallback

  if (code !== null) {
    switch (code) {
      case 'SLOT_TAKEN':
        return 'Someone else took that slot while you were dragging. Nothing was moved.'
      case 'STAFF_UNAVAILABLE':
        return 'That staff member is not working then, or is already booked.'
      case 'HOLD_EXPIRED':
        return 'That took too long and the slot was released. Try again.'
      case 'NOT_CANCELLABLE':
      case 'ALREADY_CANCELLED':
        return 'That appointment cannot be changed any more.'
      case 'NOT_FOUND':
        return 'That appointment no longer exists.'
      default:
        return detail
    }
  }
  return fallback
}

export async function rescheduleAppointmentAction(formData: FormData): Promise<ActionResult> {
  const parsed = rescheduleSchema.safeParse(fields(formData))
  if (!parsed.success) return actionError('That move was not a valid time or staff member.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const deps = coreDeps()
  const startsAt = new Date(parsed.data.startsAt)

  // The service decides the duration, so the new end time is derived, never sent by
  // the client. A client that could choose its own end time could book a 12-hour slot.
  const current = await withTenant(context.businessId, async (tx) =>
    tx.appointment.findUnique({
      where: { id: parsed.data.appointmentId },
      select: {
        serviceId: true,
        status: true,
        service: { select: { durationMin: true } },
      },
    }),
  )

  if (current === null) return actionError('That appointment no longer exists.')
  if (current.status === 'cancelled') {
    return actionError('That appointment is cancelled, so it cannot be moved.')
  }

  const endsAt = new Date(startsAt.getTime() + current.service.durationMin * 60_000)

  try {
    const held = await createHolds(deps, context.businessId, {
      serviceId: current.serviceId,
      callId: null,
      ttlMs: DASHBOARD_HOLD_TTL_MS,
      slots: [{ staffId: parsed.data.staffId, startsAt, endsAt }],
    })

    const hold = held.holds[0]
    if (hold === undefined) {
      return actionError('That slot is already taken. Nothing was moved.')
    }

    const result = await rescheduleAppointment(deps, context.businessId, {
      appointmentId: parsed.data.appointmentId,
      holdToken: hold.token,
      reason: 'Moved from the dashboard',
      confirmedByCaller: true,
    })

    if (!result.ok) return actionError(messageFor(result, 'That move did not go through.'))
  } catch (error) {
    return actionError(messageFor(error, 'That move did not go through.'))
  }

  revalidatePath(`/app/${context.slug}/appointments`)
  return actionOk('Appointment moved.')
}

export async function cancelAppointmentAction(formData: FormData): Promise<ActionResult> {
  const parsed = cancelSchema.safeParse(fields(formData))
  if (!parsed.success) return actionError('That cancellation was not valid.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  try {
    const result = await cancelAppointment(coreDeps(), context.businessId, {
      appointmentId: parsed.data.appointmentId,
      reason: parsed.data.reason ?? 'Cancelled from the dashboard',
      confirmedByCaller: true,
    })
    if (!result.ok) {
      return actionError(messageFor(result, 'That cancellation did not go through.'))
    }
  } catch (error) {
    return actionError(messageFor(error, 'That cancellation did not go through.'))
  }

  revalidatePath(`/app/${context.slug}/appointments`)
  return actionOk('Appointment cancelled.')
}

export async function createAppointmentAction(formData: FormData): Promise<ActionResult> {
  const parsed = createSchema.safeParse(fields(formData))
  if (!parsed.success) return actionError('Fill in the customer, service, staff member and time.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  let phone: string
  try {
    // Indian mobiles get typed without the country code far more often than with it.
    const raw = parsed.data.customerPhone.replace(/[^\d+]/g, '')
    phone = assertE164('customerPhone', raw.startsWith('+') ? raw : `+91${raw.replace(/^0+/, '')}`)
  } catch {
    return actionError('That phone number is not valid.', 'customerPhone')
  }

  const service = await withTenant(context.businessId, async (tx) =>
    tx.service.findUnique({
      where: { id: parsed.data.serviceId },
      select: { durationMin: true },
    }),
  )
  if (service === null) return actionError('That service no longer exists.', 'serviceId')

  const startsAt = wallToInstant(context.timeZone, parsed.data.date, parsed.data.time)
  const endsAt = new Date(startsAt.getTime() + service.durationMin * 60_000)
  const deps = coreDeps()

  try {
    const held = await createHolds(deps, context.businessId, {
      serviceId: parsed.data.serviceId,
      callId: null,
      ttlMs: DASHBOARD_HOLD_TTL_MS,
      slots: [{ staffId: parsed.data.staffId, startsAt, endsAt }],
    })

    const hold = held.holds[0]
    if (hold === undefined) return actionError('That slot is already booked.')

    const result = await bookAppointment(deps, context.businessId, {
      holdToken: hold.token,
      customerPhone: phone,
      customerName: parsed.data.customerName,
      notes: parsed.data.notes ?? null,
      source: 'dashboard',
      confirmedByCaller: true,
    })

    if (!result.ok) return actionError(messageFor(result, 'That booking did not go through.'))
  } catch (error) {
    return actionError(messageFor(error, 'That booking did not go through.'))
  }

  revalidatePath(`/app/${context.slug}/appointments`)
  return actionOk('Appointment booked.')
}

/**
 * Marking an appointment confirmed, completed or a no-show. Not a core function: none
 * of these move the time, so none of them can collide, and the exclusion constraint
 * frees the slot by itself when the status becomes one that clears `active_range`.
 */
export async function setAppointmentStatusAction(formData: FormData): Promise<ActionResult> {
  const parsed = statusSchema.safeParse(fields(formData))
  if (!parsed.success) return actionError('That status is not one we recognise.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const updated = await withTenant(context.businessId, async (tx) =>
    tx.appointment.updateMany({
      where: { id: parsed.data.appointmentId, status: { not: 'cancelled' } },
      data: { status: parsed.data.status },
    }),
  )

  if (updated.count === 0) {
    return actionError('That appointment is cancelled or no longer exists.')
  }

  revalidatePath(`/app/${context.slug}/appointments`)
  return actionOk('Status updated.')
}
