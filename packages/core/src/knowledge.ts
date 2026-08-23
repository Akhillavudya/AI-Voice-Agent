/**
 * `search_knowledge` — MASTER-PLAN 5.2.
 *
 * This is the tool that most directly enforces 5.1: "The agent never states a business
 * fact that did not come from a tool result." A knowledge search that returns a weak
 * match with no signal about how weak it is invites the model to answer anyway, from a
 * paraphrase that is half the FAQ and half its own weights. So this module does one
 * thing the repository cannot: it decides when a match is too poor to be an answer, and
 * says so in a way the agent can act on.
 */

import type { KnowledgeKind, KnowledgeMatch, KnowledgeRepository, KnowledgeRow } from './ports'
import { attempt, type Result } from './result'

/**
 * Below this, a match is not an answer.
 *
 * The value is deliberately conservative. On this product the cost of the two errors is
 * wildly asymmetric: a miss means "let me connect you to the team", which is mildly
 * annoying; a bad hit means the agent tells a customer a refund policy the business does
 * not have, which is a chargeback and a bad review.
 */
export const MIN_KNOWLEDGE_SCORE = 0.6

/**
 * How far below the best match a second result may sit and still be worth returning.
 * Anything further behind is noise, and noise in the context window is what the model
 * blends into a confident wrong answer.
 */
export const KNOWLEDGE_SCORE_MARGIN = 0.15

export const DEFAULT_KNOWLEDGE_LIMIT = 3

export type KnowledgeDeps = {
  readonly knowledge: KnowledgeRepository
}

export interface KnowledgeAnswer {
  readonly matches: readonly KnowledgeMatch[]
  /**
   * True when nothing cleared the threshold. The agent's instruction for this case is
   * to say it does not have that information and offer to connect the caller — never to
   * fill the gap. Returning an empty array alone would leave "no answer" and "the tool
   * broke" looking identical.
   */
  readonly noConfidentMatch: boolean
}

export async function searchKnowledge(
  deps: KnowledgeDeps,
  businessId: string,
  question: string,
  options: { readonly limit?: number; readonly minScore?: number } = {},
): Promise<Result<KnowledgeAnswer>> {
  return attempt(async () => {
    const limit = options.limit ?? DEFAULT_KNOWLEDGE_LIMIT
    const minScore = options.minScore ?? MIN_KNOWLEDGE_SCORE

    const trimmed = question.trim()
    if (trimmed.length === 0) return { matches: [], noConfidentMatch: true }

    // Over-fetch, then filter. Asking the store for exactly `limit` and then throwing
    // half of them away on score gives the caller fewer good answers than exist.
    const raw = await deps.knowledge.search(businessId, trimmed, limit * 2)
    const active = raw
      .filter((match) => match.entry.isActive && match.score >= minScore)
      .sort((a, b) => b.score - a.score)

    const best = active[0]
    if (best === undefined) return { matches: [], noConfidentMatch: true }

    const kept = active
      .filter((match) => best.score - match.score <= KNOWLEDGE_SCORE_MARGIN)
      .slice(0, limit)

    return { matches: kept, noConfidentMatch: false }
  })
}

/**
 * Everything the business has written down, for the dashboard and for seeding an eval.
 * Not for the call path — 5.6 is explicit that FAQs are a tool, not prompt text, because
 * a business with forty of them would blow the prompt to four thousand tokens a turn.
 */
export async function listKnowledge(
  deps: KnowledgeDeps,
  businessId: string,
  options: { readonly kind?: KnowledgeKind } = {},
): Promise<Result<readonly KnowledgeRow[]>> {
  return attempt(async () => {
    const listOptions = options.kind === undefined ? undefined : { kind: options.kind }
    return deps.knowledge.list(businessId, listOptions)
  })
}
