/**
 * Answering an inbound call: number → tenant → subscription → spend guard → `calls` row.
 *
 * This runs in the provider's answer webhook, in `apps/web`, before any media socket is
 * offered. MASTER-PLAN 6.4 and VOICE.md §7.2 are both explicit that the spend guard is
 * checked *here*: "A tripped tenant never reaches `apps/voice`." A guard consulted after
 * the WebSocket is open is a guard that has already let the expensive thing happen.
 *
 * It lives in core rather than in the webhook because it is a decision, not a transport:
 * `/dev/call` takes exactly the same path with the mock provider, and if the two
 * diverged, the thing developers exercise all day would not be the thing that answers
 * the phone.
 *
 * The one thing core does not do is mint the JWT. That is a transport credential; the
 * caller receives a decision and turns it into whatever its provider wants.
 */

import { startCall } from './calls'
import { assertE164 } from './phone'
import type {
  CallRepository,
  CallRow,
  Clock,
  CustomerRepository,
  PhoneNumberRepository,
  SpendGuardRepository,
  SubscriptionRepository,
} from './ports'
import type { BusinessRepository } from './ports'
import { attempt, type Result } from './result'
import { checkSpendGuard, type SpendUsage } from './spend-guard'
import type { E164 } from './types'

export type AnswerDeps = {
  readonly phoneNumbers: PhoneNumberRepository
  readonly businesses: BusinessRepository
  readonly subscriptions: SubscriptionRepository
  readonly spendGuards: SpendGuardRepository
  readonly calls: CallRepository
  readonly customers: CustomerRepository
  readonly clock: Clock
}

export interface AnswerInput {
  readonly from: string
  readonly to: string
  readonly providerCallSid: string
}

/** Subscription statuses that may still answer a phone. A past-due tenant is not cut off
 *  mid-billing-cycle; a cancelled one is. */
const ANSWERABLE_STATUSES: readonly string[] = ['trialing', 'active', 'past_due']

export type AnswerDecision =
  | {
      readonly kind: 'connect'
      readonly businessId: string
      readonly call: CallRow
      readonly timeZone: string
      readonly customerId: string | null
      readonly customerName: string | null
      readonly usage: SpendUsage
    }
  /** Known tenant, but the AI must not pick up. The caller still gets a human. */
  | {
      readonly kind: 'divert'
      readonly businessId: string
      readonly call: CallRow
      readonly reason: 'spend_minutes' | 'spend_cost' | 'spend_manual' | 'subscription'
    }
  /** Nobody owns this number. Nothing is recorded — there is no tenant to record it to. */
  | { readonly kind: 'unknown_number'; readonly to: E164 }

/**
 * Resolves an inbound call to a decision, creating the `calls` row on the way.
 *
 * The row is created even for a divert. A call that was refused is still a call the owner
 * needs to see on the dashboard tomorrow morning, and "we stopped answering at 3pm" is
 * exactly the fact a tripped spend guard has to be able to explain.
 */
export async function answerInboundCall(
  deps: AnswerDeps,
  input: AnswerInput,
): Promise<Result<AnswerDecision>> {
  const resolved = await attempt(async () => {
    const to = assertE164('to', input.to)
    const from = assertE164('from', input.from)
    const number = await deps.phoneNumbers.findByE164(to)
    if (number === null || number.status !== 'active') return { to, from, tenant: null }
    const settings = await deps.businesses.findSettings(number.businessId)
    if (settings === null) return { to, from, tenant: null }
    return { to, from, tenant: { businessId: number.businessId, timeZone: settings.timeZone } }
  })
  if (!resolved.ok) return resolved

  const { to, from, tenant } = resolved.data
  if (tenant === null) return { ok: true, data: { kind: 'unknown_number', to } }

  const started = await startCall(deps, tenant.businessId, {
    providerCallSid: input.providerCallSid,
    fromNumber: from,
    toNumber: to,
  })
  if (!started.ok) return started
  const call = started.data.call

  return attempt(async () => {
    const subscription = await deps.subscriptions.findActive(tenant.businessId)
    if (subscription !== null && !ANSWERABLE_STATUSES.includes(subscription.status)) {
      return { kind: 'divert', businessId: tenant.businessId, call, reason: 'subscription' }
    }

    const guard = await checkSpendGuard(deps, tenant.businessId, tenant.timeZone)
    if (!guard.ok) {
      // A guard that cannot be read is not a licence to spend. Divert.
      return { kind: 'divert', businessId: tenant.businessId, call, reason: 'spend_manual' }
    }
    if (!guard.data.allowed) {
      const reason =
        guard.data.reason === 'minutes'
          ? 'spend_minutes'
          : guard.data.reason === 'cost'
            ? 'spend_cost'
            : 'spend_manual'
      return { kind: 'divert', businessId: tenant.businessId, call, reason }
    }

    // Caller ID, so the prompt can greet a returning customer by name rather than asking
    // who they are. A miss is ordinary and costs nothing.
    const customer = await deps.customers.findByPhone(tenant.businessId, from)

    return {
      kind: 'connect',
      businessId: tenant.businessId,
      call,
      timeZone: tenant.timeZone,
      customerId: customer?.id ?? null,
      customerName: customer?.name ?? null,
      usage: guard.data.usage,
    }
  })
}
