/**
 * Everything a call needs before the first word is spoken: the profile, the config, the
 * open/closed state, the assembled prompt, and the tool list.
 *
 * Separated from the runner because `apps/voice` needs this at answer time — before the
 * media socket is up — and because the CLI and the eval harness build a session the same
 * way. One code path for "what does this call look like" means the eval is testing the
 * thing that actually runs.
 */

import { addLocalDays, localDateOf } from '@nova/core'
import { spokenDateTime } from './format'
import type { AgentDeps, AiConfig, BusinessProfile } from './ports'
import { buildSystemPrompt } from './prompt'
import { openStateAt, resolveOpeningDays } from './tools/hours'
import { toolDefinitions, type ToolDefinition } from './tools/registry'
import type { ToolName } from './schemas/tools'

export interface CallSessionInput {
  readonly businessId: string
  readonly callId: string
  readonly callerPhone: string | null
  readonly now: Date
  /** Set when caller ID matched a customer, so the prompt can greet them by name. */
  readonly knownCustomerName?: string | null
}

export interface CallSession {
  readonly businessId: string
  readonly callId: string
  readonly callerPhone: string | null
  readonly profile: BusinessProfile
  readonly config: AiConfig
  readonly systemPrompt: string
  readonly tools: readonly ToolDefinition[]
  readonly isOpenNow: boolean
}

export class SessionSetupError extends Error {
  override readonly name = 'SessionSetupError'
}

const OPEN_STATE_HORIZON_DAYS = 14

export async function openCallSession(
  deps: AgentDeps,
  input: CallSessionInput,
): Promise<CallSession> {
  const profile = await deps.profiles.find(input.businessId)
  if (profile === null) throw new SessionSetupError(`no business ${input.businessId}`)

  const config = await deps.aiConfigs.find(input.businessId)
  if (config === null) throw new SessionSetupError(`no ai_config for ${input.businessId}`)

  const today = localDateOf(profile.timeZone, input.now.getTime())
  const [businessHours, holidays] = await Promise.all([
    deps.schedule.listBusinessHours(input.businessId),
    deps.schedule.listHolidays(input.businessId, today, addLocalDays(today, OPEN_STATE_HORIZON_DAYS)),
  ])

  const state = openStateAt(
    resolveOpeningDays({
      timeZone: profile.timeZone,
      from: today,
      to: addLocalDays(today, OPEN_STATE_HORIZON_DAYS),
      businessHours,
      holidays,
    }),
    input.now,
  )

  const systemPrompt = buildSystemPrompt({
    profile,
    config,
    now: input.now,
    caller: { phone: input.callerPhone, knownName: input.knownCustomerName ?? null },
    isOpenNow: state.isOpenNow,
    reopensSpoken:
      state.reopensAt === null ? null : spokenDateTime(profile.timeZone, state.reopensAt, input.now),
  })

  return {
    businessId: input.businessId,
    callId: input.callId,
    callerPhone: input.callerPhone,
    profile,
    config,
    systemPrompt,
    tools: toolDefinitions({ disabled: disabledTools(config) }),
    isOpenNow: state.isOpenNow,
  }
}

/**
 * A tool a business has switched off is not offered at all.
 *
 * Removing it from the list beats letting the model call it and receive `NOT_ALLOWED`:
 * the handler still refuses (the flag is checked there too), but a caller never hears
 * "let me book that — actually, I can't".
 */
function disabledTools(config: AiConfig): ToolName[] {
  const off: ToolName[] = []
  if (!config.allowBooking) off.push('book_appointment')
  if (!config.allowCancel) off.push('cancel_appointment')
  if (!config.allowReschedule) off.push('reschedule_appointment')
  return off
}
