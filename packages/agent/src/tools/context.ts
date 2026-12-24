/**
 * The context the executor injects into every handler — AGENT.md §4 rule 5.
 *
 * `businessId` is here and **in no schema anywhere**. That is the whole mechanism: a
 * caller cannot supply a tenant because there is no parameter to supply it in, and a
 * handler cannot forget one because it is the first thing every core call takes.
 *
 * `turnSeq` is here because it is part of the idempotency key (rule 6): the same tool
 * called again on a later turn is a legitimately different call, and must not be served
 * from the cache of the earlier one.
 */

import type { E164 } from '@nova/core'
import type { AiConfig, BusinessProfile } from '../ports'

export interface ToolContext {
  /** Injected server-side from the `calls` row. Never from the model. */
  readonly businessId: string
  readonly callId: string
  readonly turnSeq: number
  /** The number the caller is calling from, or null when withheld. */
  readonly callerPhone: E164 | null
  readonly now: Date
  readonly profile: BusinessProfile
  readonly config: AiConfig
}

export const timeZoneOf = (ctx: ToolContext): string => ctx.profile.timeZone
export const localeOf = (ctx: ToolContext): string => ctx.profile.locale
export const currencyOf = (ctx: ToolContext): string => ctx.profile.currency
