/**
 * The booking path: `check_availability`, `book_appointment`, `reschedule_appointment`,
 * `cancel_appointment`.
 *
 * These handlers are thin on purpose. The two-phase hold pattern, the exclusion
 * constraint, the transaction ordering and the SLOT_TAKEN mapping all live in
 * `@nova/core` where they are unit-tested without a model in the loop. What is added
 * here is the part that only matters when a person is listening: opaque tokens, spoken
 * times, and error messages that can be said out loud.
 */

import {
  bookAppointment as bookAppointmentCore,
  cancelAppointment as cancelAppointmentCore,
  checkAvailability as checkAvailabilityCore,
  computeAvailability,
  rescheduleAppointment as rescheduleAppointmentCore,
  addLocalDays,
  localDateOf,
  searchKnowledge as searchKnowledgeCore,
  DEFAULT_AVAILABILITY_POLICY,
  MAX_RANGE_DAYS,
  type LocalDate,
  type PartOfDay,
} from '@nova/core'
import { isoWithOffset, money, spokenDateTime } from '../../format'
import { codeFromCore, fail, ok, type ToolResult } from '../../schemas/primitives'
import type { AgentDeps } from '../../ports'
import type { ToolContext } from '../context'
import type { z } from 'zod'
import type {
  bookAppointmentArgs,
  cancelAppointmentArgs,
  checkAvailabilityArgs,
  rescheduleAppointmentArgs,
} from '../../schemas/tools'

/** How far past the searched range to look for `next_available_date`. */
const NEXT_AVAILABLE_HORIZON_DAYS = 14

export async function checkAvailability(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof checkAvailabilityArgs>,
): Promise<ToolResult<unknown>> {
  const timeZone = ctx.profile.timeZone
  const today = localDateOf(timeZone, ctx.now.getTime())

  const from: LocalDate = args.date ?? args.date_from ?? today
  const requestedTo: LocalDate = args.date ?? args.date_to ?? from
  // 5.3 caps the span at 14 days. Clamped rather than rejected — the caller asked a
  // reasonable question and a VALIDATION error would waste a turn of their time.
  const to = clampRange(from, requestedTo)

  const result = await checkAvailabilityCore(deps, ctx.businessId, {
    serviceId: args.service_id,
    from,
    to,
    callId: ctx.callId,
    preference: {
      staffId: args.staff_id,
      partOfDay: args.part_of_day === 'any' ? undefined : (args.part_of_day as PartOfDay),
      nearTime: args.preferred_time,
    },
  })

  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  const slots = result.data.slots
  const holdExpiry = slots.length === 0 ? null : firstExpiry(ctx)

  return ok({
    slots: slots.map((slot) => ({
      hold_token: slot.holdToken,
      starts_at: isoWithOffset(timeZone, slot.startsAt),
      ends_at: isoWithOffset(timeZone, slot.endsAt),
      spoken_time: spokenDateTime(timeZone, slot.startsAt, ctx.now),
      staff_id: slot.staffId,
      staff_name: slot.staffName,
    })),
    hold_expires_at: holdExpiry,
    searched_from: from,
    searched_to: to,
    no_availability_reason: slots.length === 0 ? mapReason(result.data.reason) : null,
    // Turns a dead end into a conversation: "we're full Tuesday, but Wednesday morning
    // is open — shall I look there?"
    next_available_date:
      slots.length === 0 ? await probeNextDate(deps, ctx, args.service_id, to, args.staff_id) : null,
  })
}

function firstExpiry(ctx: ToolContext): string {
  // Core stamps every hold in one batch with the same TTL, so one instant describes all
  // of them. Recomputed rather than read back: the rows are already gone from scope.
  const expires = new Date(ctx.now.getTime() + 120_000)
  return isoWithOffset(ctx.profile.timeZone, expires)
}

function clampRange(from: LocalDate, to: LocalDate): LocalDate {
  if (to < from) return from
  const limit = addLocalDays(from, MAX_RANGE_DAYS - 1)
  return to > limit ? limit : to
}

function mapReason(
  reason: string | null,
): 'fully_booked' | 'closed_all_days' | 'staff_unavailable' | 'too_soon' | 'too_far' | null {
  switch (reason) {
    case 'closed_every_day':
      return 'closed_all_days'
    case 'no_eligible_staff':
    case 'staff_not_scheduled':
      return 'staff_unavailable'
    case 'outside_notice_window':
      return 'too_soon'
    case 'service_does_not_fit':
    case 'fully_booked':
      return 'fully_booked'
    default:
      return reason === null ? null : 'fully_booked'
  }
}

/**
 * The first date after the searched range with any capacity at all.
 *
 * Runs the *pure* half of the availability algorithm (`computeAvailability`) rather than
 * `checkAvailability`, because this is a probe: it must not create holds. A probe that
 * reserved slots would block the calendar for two minutes for times nobody has been
 * offered, which is exactly the bug MASTER-PLAN 4.3 warns about.
 *
 * Only runs when the primary search found nothing, so it is never on the critical path.
 */
async function probeNextDate(
  deps: AgentDeps,
  ctx: ToolContext,
  serviceId: string,
  after: LocalDate,
  staffId: string | undefined,
): Promise<LocalDate | null> {
  const settings = await deps.businesses.findSettings(ctx.businessId)
  const service = await deps.schedule.findService(ctx.businessId, serviceId)
  if (settings === null || service === null) return null

  const staff = await deps.schedule.listEligibleStaff(ctx.businessId, serviceId)
  if (staff.length === 0) return null
  const staffIds = staff.map((member) => member.id)

  const from = addLocalDays(after, 1)
  const to = addLocalDays(from, NEXT_AVAILABLE_HORIZON_DAYS - 1)
  const windowFrom = new Date(ctx.now.getTime())
  const windowTo = new Date(Date.parse(`${to}T23:59:59Z`) + 86_400_000)

  const [businessHours, holidays, staffSchedules, timeOff, busy] = await Promise.all([
    deps.schedule.listBusinessHours(ctx.businessId),
    deps.schedule.listHolidays(ctx.businessId, from, to),
    deps.schedule.listStaffSchedules(ctx.businessId, staffIds),
    deps.schedule.listTimeOff(ctx.businessId, staffIds, windowFrom, windowTo),
    deps.schedule.listBusy(ctx.businessId, staffIds, windowFrom, windowTo, ctx.now),
  ])

  const computed = computeAvailability({
    timeZone: settings.timeZone,
    now: ctx.now,
    service,
    staff,
    range: { from, to },
    businessHours,
    holidays,
    staffSchedules,
    timeOff,
    busy,
    policy: settings.policy ?? DEFAULT_AVAILABILITY_POLICY,
    preference: { staffId },
    limit: 1,
  })

  return computed.slots[0]?.localDate ?? null
}

/* ------------------------------------------------------------------ writes */

export async function bookAppointment(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof bookAppointmentArgs>,
): Promise<ToolResult<unknown>> {
  if (!ctx.config.allowBooking) {
    return fail('NOT_ALLOWED', 'I cannot make bookings on this line, but the team can.')
  }

  const result = await bookAppointmentCore(deps, ctx.businessId, {
    holdToken: args.hold_token,
    customerPhone: args.customer_phone,
    customerName: args.customer_name,
    notes: args.notes ?? null,
    callId: ctx.callId,
    confirmedByCaller: true,
  })
  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  const appointment = result.data.appointment
  const [service, staff] = await Promise.all([
    deps.catalog.find(ctx.businessId, appointment.serviceId),
    deps.catalog.findStaff(ctx.businessId, appointment.staffId),
  ])
  const timeZone = ctx.profile.timeZone

  return ok({
    appointment_id: appointment.id,
    starts_at: isoWithOffset(timeZone, appointment.startsAt),
    ends_at: isoWithOffset(timeZone, appointment.endsAt),
    spoken_time: spokenDateTime(timeZone, appointment.startsAt, ctx.now),
    service_name: service?.name ?? 'your appointment',
    staff_name: staff?.name ?? 'the team',
    price: money(service?.priceMinor ?? 0, service?.currency ?? ctx.profile.currency, ctx.profile.locale),
    customer_id: result.data.customerId,
    customer_was_existing: !result.data.customerCreated,
  })
}

export async function rescheduleAppointment(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof rescheduleAppointmentArgs>,
): Promise<ToolResult<unknown>> {
  if (!ctx.config.allowReschedule) {
    return fail('NOT_ALLOWED', 'I cannot move bookings on this line, but the team can.')
  }

  const result = await rescheduleAppointmentCore(deps, ctx.businessId, {
    appointmentId: args.appointment_id,
    holdToken: args.hold_token,
    callId: ctx.callId,
    confirmedByCaller: true,
  })
  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  const appointment = result.data.appointment
  const [service, staff] = await Promise.all([
    deps.catalog.find(ctx.businessId, appointment.serviceId),
    deps.catalog.findStaff(ctx.businessId, appointment.staffId),
  ])
  const timeZone = ctx.profile.timeZone

  return ok({
    appointment_id: appointment.id,
    previous_starts_at: isoWithOffset(timeZone, result.data.previous.startsAt),
    starts_at: isoWithOffset(timeZone, appointment.startsAt),
    ends_at: isoWithOffset(timeZone, appointment.endsAt),
    spoken_time: spokenDateTime(timeZone, appointment.startsAt, ctx.now),
    service_name: service?.name ?? 'your appointment',
    staff_name: staff?.name ?? 'the team',
  })
}

export async function cancelAppointment(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof cancelAppointmentArgs>,
): Promise<ToolResult<unknown>> {
  if (!ctx.config.allowCancel) {
    return fail('NOT_ALLOWED', 'I cannot cancel bookings on this line, but the team can.')
  }

  const existing = await deps.appointments.findById(ctx.businessId, args.appointment_id)
  const result = await cancelAppointmentCore(deps, ctx.businessId, {
    appointmentId: args.appointment_id,
    reason: args.reason ?? null,
    callId: ctx.callId,
    confirmedByCaller: true,
  })
  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  const appointment = result.data.appointment
  const service = await deps.catalog.find(ctx.businessId, appointment.serviceId)
  const startsAt = existing?.startsAt ?? appointment.startsAt
  const timeZone = ctx.profile.timeZone

  return ok({
    appointment_id: appointment.id,
    cancelled_starts_at: isoWithOffset(timeZone, startsAt),
    spoken_time: spokenDateTime(timeZone, startsAt, ctx.now),
    service_name: service?.name ?? 'your appointment',
    cancellation_policy_note: await policyNote(deps, ctx),
  })
}

/**
 * The cancellation policy, from `knowledge_entries` and nowhere else.
 *
 * Returns null rather than something reasonable-sounding when the business has not
 * written one down. A fee the agent invents is a fee the business has to honour.
 */
async function policyNote(deps: AgentDeps, ctx: ToolContext): Promise<string | null> {
  const result = await searchKnowledgeCore(deps, ctx.businessId, 'cancellation policy', {
    limit: 1,
  })
  if (!result.ok || result.data.noConfidentMatch) return null
  return result.data.matches[0]?.entry.answer ?? null
}
