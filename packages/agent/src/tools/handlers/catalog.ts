/**
 * `list_services`, `get_service`, `search_knowledge` — the three tools that carry every
 * business fact the agent is allowed to say.
 *
 * MASTER-PLAN 5.6 is explicit that none of this belongs in the prompt: forty services
 * would cost four thousand tokens on every turn of every call. It is a tool, and the
 * cost is one round trip when a caller actually asks.
 */

import { searchKnowledge as searchKnowledgeCore } from '@nova/core'
import { money, spokenDuration } from '../../format'
import { fail, ok, type ToolResult } from '../../schemas/primitives'
import type { AgentDeps, ServiceCatalogRow } from '../../ports'
import type { ToolContext } from '../context'
import type { z } from 'zod'
import type { getServiceArgs, listServicesArgs, searchKnowledgeArgs } from '../../schemas/tools'

export async function listServices(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof listServicesArgs>,
): Promise<ToolResult<unknown>> {
  const found = await deps.catalog.search(ctx.businessId, {
    query: args.query,
    limit: args.limit,
  })

  return ok({
    services: found.rows.map((row) => summarise(ctx, row)),
    total_count: found.totalCount,
    // So the agent says "we have about thirty — what are you after?" instead of reading
    // ten and implying that is all of them.
    truncated: found.totalCount > found.rows.length,
  })
}

export async function getService(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof getServiceArgs>,
): Promise<ToolResult<unknown>> {
  const service = await deps.catalog.find(ctx.businessId, args.service_id)
  // Not-found, not forbidden: another tenant's service is indistinguishable from one
  // that does not exist (MASTER-PLAN 4.4).
  if (service === null) return fail('NOT_FOUND', 'I cannot find that service on our list.')

  const staff = await deps.schedule.listEligibleStaff(ctx.businessId, service.id)

  return ok({
    ...summarise(ctx, service),
    available_staff: staff.map((member) => ({ staff_id: member.id, name: member.name })),
  })
}

function summarise(ctx: ToolContext, row: ServiceCatalogRow) {
  return {
    service_id: row.id,
    name: row.name,
    description: row.description,
    price: money(row.priceMinor, row.currency, ctx.profile.locale),
    duration_min: row.durationMin,
    spoken_duration: spokenDuration(row.durationMin),
  }
}

/**
 * FAQ and policy lookup.
 *
 * The `no_confident_match` flag is passed straight through from core rather than being
 * inferred from an empty array here. The agent's instruction for that flag is to say it
 * does not know and offer a human — the "FAQ miss (must not invent)" scenario in the
 * golden set is the test that the flag survives this far intact.
 */
export async function searchKnowledge(
  deps: AgentDeps,
  ctx: ToolContext,
  args: z.infer<typeof searchKnowledgeArgs>,
): Promise<ToolResult<unknown>> {
  const result = await searchKnowledgeCore(deps, ctx.businessId, args.question)
  if (!result.ok) return fail('UNAVAILABLE', 'I cannot look that up right now.', true)

  return ok({
    matches: result.data.matches.map((match) => ({
      question: match.entry.question,
      answer: match.entry.answer,
      kind: match.entry.kind,
      score: Math.min(1, Math.max(0, match.score)),
    })),
    no_confident_match: result.data.noConfidentMatch,
  })
}
