/**
 * `create_lead` and `add_call_note` — what turns a call the AI could not complete into
 * something the business can still act on.
 *
 * `create_lead` is level 2 of the failure ladder (AGENT.md §5) as well as a tool the
 * agent chooses deliberately. Both paths are the same code: a lead captured because the
 * booking system was down looks like any other lead on the owner's dashboard, with the
 * reason in `notes`.
 */

import { createLead as createLeadCore } from '@nova/core'
import { codeFromCore, fail, ok, type ToolResult } from '../../schemas/primitives'
import type { AgentDeps } from '../../ports'
import type { ToolContext } from '../context'
import type { z } from 'zod'
import type { addCallNoteArgs, createLeadArgs } from '../../schemas/tools'

export async function createLead(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof createLeadArgs>,
): Promise<ToolResult<unknown>> {
  const result = await createLeadCore(deps, ctx.businessId, {
    name: args.name,
    phone: args.phone,
    interest: args.interest,
    preferredTime: args.preferred_time ?? null,
    notes: args.notes ?? null,
    callId: ctx.callId,
    source: 'ai_call',
  })
  if (!result.ok) return fail(codeFromCore(result.code), result.message, result.retryable)

  // `created: false` means core matched an untouched lead from the same number within
  // the dedupe window. The agent says "thanks, they'll call you back" either way — the
  // caller does not need to know they rang twice.
  return ok({ lead_id: result.data.lead.id, created: !result.data.deduplicated })
}

export async function addCallNote(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof addCallNoteArgs>,
): Promise<ToolResult<unknown>> {
  await deps.audit.record(ctx.businessId, {
    action: 'call.note_added',
    entity: 'call',
    entityId: ctx.callId,
    actorUserId: null,
    after: { text: args.text, turnSeq: ctx.turnSeq },
  })

  return ok({ saved: true as const })
}
