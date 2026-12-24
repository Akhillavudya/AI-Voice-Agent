/**
 * `get_business_info` and `get_hours` — the two tools that answer "who are you and when
 * can I come in" without the model knowing either fact.
 */

import { addLocalDays, localDateOf, type LocalDate } from '@nova/core'
import { isoWithOffset, spokenWindow, weekdayNameOfDate } from '../../format'
import { ok, type ToolResult } from '../../schemas/primitives'
import type { AgentDeps } from '../../ports'
import type { ToolContext } from '../context'
import { openStateAt, resolveOpeningDays } from '../hours'
import type { z } from 'zod'
import type { getBusinessInfoArgs, getHoursArgs } from '../../schemas/tools'

/** How far ahead to look for the next opening when the business is closed right now. */
const REOPEN_HORIZON_DAYS = 14

const MAX_HOURS_DAYS = 30

export async function getBusinessInfo(
  deps: AgentDeps,
  ctx: ToolContext,
  _args: z.infer<typeof getBusinessInfoArgs>,
): Promise<ToolResult<unknown>> {
  const timeZone = ctx.profile.timeZone
  const today = localDateOf(timeZone, ctx.now.getTime())

  const [businessHours, holidays] = await Promise.all([
    deps.schedule.listBusinessHours(ctx.businessId),
    deps.schedule.listHolidays(ctx.businessId, today, addLocalDays(today, REOPEN_HORIZON_DAYS)),
  ])

  const days = resolveOpeningDays({
    timeZone,
    from: today,
    to: addLocalDays(today, REOPEN_HORIZON_DAYS),
    businessHours,
    holidays,
  })
  const state = openStateAt(days, ctx.now)

  return ok({
    name: ctx.profile.name,
    industry: ctx.profile.industry,
    description: ctx.profile.description,
    address: ctx.profile.address,
    public_phone: ctx.profile.publicPhone,
    website: ctx.profile.website,
    timezone: timeZone,
    local_time: isoWithOffset(timeZone, ctx.now),
    is_open_now: state.isOpenNow,
    closes_at_today: state.closesAtToday === null ? null : isoWithOffset(timeZone, state.closesAtToday),
    reopens_at: state.reopensAt === null ? null : isoWithOffset(timeZone, state.reopensAt),
  })
}

export async function getHours(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof getHoursArgs>,
): Promise<ToolResult<unknown>> {
  const timeZone = ctx.profile.timeZone
  const today = localDateOf(timeZone, ctx.now.getTime())

  const from: LocalDate = args.from ?? today
  const requestedTo: LocalDate = args.to ?? addLocalDays(from, 7)
  // Clamped rather than rejected: a model asking for a year of hours has made a harmless
  // mistake, and a VALIDATION error would cost the caller a turn to fix nothing.
  const to = clampRange(from, requestedTo)

  const [businessHours, holidays] = await Promise.all([
    deps.schedule.listBusinessHours(ctx.businessId),
    deps.schedule.listHolidays(ctx.businessId, from, to),
  ])

  const days = resolveOpeningDays({ timeZone, from, to, businessHours, holidays })

  return ok({
    timezone: timeZone,
    days: days.map((day) => ({
      date: day.date,
      weekday: weekdayNameOfDate(day.date),
      is_closed: day.isClosed,
      closed_reason: day.closedReason,
      windows: day.windows.map((window) => ({
        opens_at: isoWithOffset(timeZone, window.opensAt),
        closes_at: isoWithOffset(timeZone, window.closesAt),
        spoken: spokenWindow(window.opensAtLocal, window.closesAtLocal),
      })),
    })),
  })
}

function clampRange(from: LocalDate, to: LocalDate): LocalDate {
  const limit = addLocalDays(from, MAX_HOURS_DAYS - 1)
  if (to < from) return from
  return to > limit ? limit : to
}
