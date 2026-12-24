/**
 * `find_customer`, `list_customer_appointments`, `upsert_customer`.
 *
 * `find_customer` is deliberately shallow: one upcoming appointment, a visit count, a
 * last service. Not notes, not tags, not email, not the full booking history. Caller ID
 * is trivially spoofable, so the blast radius of a spoofed number is capped at what a
 * receptionist would say to a stranger who knew your phone number.
 */

import {
  findCustomerByPhone,
  getCustomerHistory,
  upsertCustomer as upsertCustomerCore,
  type AppointmentRow,
} from '@nova/core'
import { isoWithOffset, spokenDateTime } from '../../format'
import { codeFromCore, fail, ok, type ToolResult } from '../../schemas/primitives'
import type { AgentDeps } from '../../ports'
import type { ToolContext } from '../context'
import type { z } from 'zod'
import type {
  findCustomerArgs,
  listCustomerAppointmentsArgs,
  upsertCustomerArgs,
} from '../../schemas/tools'

export async function findCustomer(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof findCustomerArgs>,
): Promise<ToolResult<unknown>> {
  const result = await findCustomerByPhone(deps, ctx.businessId, args.phone)
  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  const history = result.data
  // A new caller is the normal case, not a failure. Returning NOT_FOUND here would put
  // the agent on the failure ladder forty times a day.
  if (history === null) {
    return ok({
      found: false,
      customer_id: null,
      name: null,
      visit_count: 0,
      last_visit_at: null,
      last_service_name: null,
      upcoming_appointment: null,
    })
  }

  const next = history.upcoming[0] ?? null
  const timeZone = ctx.profile.timeZone

  return ok({
    found: true,
    customer_id: history.customer.id,
    name: history.customer.name,
    visit_count: history.totalVisits,
    last_visit_at:
      history.lastVisitAt === null ? null : isoWithOffset(timeZone, history.lastVisitAt),
    last_service_name: null,
    upcoming_appointment: next === null ? null : await describeAppointment(deps, ctx, next),
  })
}

export async function listCustomerAppointments(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof listCustomerAppointmentsArgs>,
): Promise<ToolResult<unknown>> {
  const result = await getCustomerHistory(deps, ctx.businessId, args.customer_id)
  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  const page = await deps.appointments.listForCustomer(ctx.businessId, args.customer_id, {
    limit: 50,
  })
  const now = ctx.now.getTime()
  const inScope = page.items.filter((row) => {
    if (args.scope === 'upcoming') return row.startsAt.getTime() >= now
    if (args.scope === 'past') return row.startsAt.getTime() < now
    return true
  })

  const appointments = await Promise.all(
    inScope.slice(0, args.limit).map(async (row) => ({
      ...(await describeAppointment(deps, ctx, row)),
      status: row.status,
    })),
  )

  return ok({ appointments })
}

export async function upsertCustomer(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof upsertCustomerArgs>,
): Promise<ToolResult<unknown>> {
  const result = await upsertCustomerCore(deps, ctx.businessId, {
    phone: args.phone,
    name: args.name ?? null,
    email: args.email ?? null,
  })
  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  return ok({ customer_id: result.data.customer.id, created: result.data.created })
}

/** Shared read-back shape. The names come from the catalogue, never from the model. */
export async function describeAppointment(
  deps: AgentDeps,
  ctx: ToolContext,
  row: AppointmentRow,
): Promise<{
  appointment_id: string
  service_id: string
  starts_at: string
  spoken_time: string
  service_name: string
  staff_name: string
}> {
  const [service, staff] = await Promise.all([
    deps.catalog.find(ctx.businessId, row.serviceId),
    deps.catalog.findStaff(ctx.businessId, row.staffId),
  ])

  return {
    appointment_id: row.id,
    service_id: row.serviceId,
    starts_at: isoWithOffset(ctx.profile.timeZone, row.startsAt),
    spoken_time: spokenDateTime(ctx.profile.timeZone, row.startsAt, ctx.now),
    service_name: service?.name ?? 'your appointment',
    staff_name: staff?.name ?? 'the team',
  }
}
