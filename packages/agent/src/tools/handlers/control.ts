/**
 * `transfer_to_human`, `take_voicemail`, `end_call`.
 *
 * "Talk to a person" must work on the first ask, at every level of the failure ladder,
 * without argument (AGENT.md §5.3). So `transfer_to_human` never fails: when nobody is
 * available it returns `transferring: false` with a `fallback`, and the agent offers a
 * message instead. An error here would be the one place a caller could get stuck.
 */

import { ok, type ToolResult } from '../../schemas/primitives'
import type { AgentDeps } from '../../ports'
import type { ToolContext } from '../context'
import type { z } from 'zod'
import type { endCallArgs, takeVoicemailArgs, transferToHumanArgs } from '../../schemas/tools'

export async function transferToHuman(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof transferToHumanArgs>,
): Promise<ToolResult<unknown>> {
  const outcome = await deps.escalation.transfer(ctx.businessId, {
    callId: ctx.callId,
    reason: args.reason,
    contextSummary: args.context_summary,
  })

  await deps.calls.addIntent(ctx.businessId, ctx.callId, 'transfer')

  return ok({
    transferring: outcome.transferring,
    // A description, never the number. Reading an escalation number aloud hands the
    // caller a way around the system and leaks a staff mobile.
    to_description: outcome.toDescription,
    fallback: outcome.fallback,
  })
}

export async function takeVoicemail(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof takeVoicemailArgs>,
): Promise<ToolResult<unknown>> {
  const outcome = await deps.escalation.voicemail(ctx.businessId, {
    callId: ctx.callId,
    reason: args.reason,
  })

  // `recording: false` is an explicit state, not a silent no-op: when recording is off
  // or consent was declined the agent takes the message as a note instead.
  return ok({
    recording: outcome.recording,
    prompt_to_speak: outcome.promptToSpeak,
  })
}

export async function endCall(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof endCallArgs>,
): Promise<ToolResult<unknown>> {
  await deps.escalation.endCall(ctx.businessId, {
    callId: ctx.callId,
    reason: args.reason,
    closingLine: args.closing_line ?? null,
  })

  return ok({ ending: true as const })
}
