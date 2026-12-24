/**
 * In-memory implementations of the five ports `packages/agent` adds on top of core's.
 *
 * Core's own ports already have in-memory implementations (`@nova/core/testing`); these
 * complete the set so the eval harness can run the *real* tool layer with no database
 * (MASTER-PLAN 9.2) and so `PROVIDER_MODE=mock` is a working product rather than a demo.
 *
 * They enforce the parts of the contract the tool layer depends on — cross-tenant reads
 * return null, the idempotency key is unique — because a fake more permissive than
 * Postgres turns every test written against it into a lie.
 */

import type { StaffRow } from '@nova/core'
import type {
  AiConfig,
  AiConfigRepository,
  BusinessProfile,
  BusinessProfileRepository,
  EscalationPort,
  ServiceCatalogRepository,
  ServiceCatalogRow,
  ServiceSearch,
  ToolInvocationRepository,
  ToolInvocationRow,
  TransferOutcome,
  VoicemailOutcome,
} from '../ports'

export class InMemoryProfileRepository implements BusinessProfileRepository {
  readonly rows: BusinessProfile[] = []

  async find(businessId: string): Promise<BusinessProfile | null> {
    return this.rows.find((row) => row.businessId === businessId) ?? null
  }

  async findBySlug(slug: string): Promise<BusinessProfile | null> {
    return this.rows.find((row) => row.slug === slug) ?? null
  }
}

export class InMemoryAiConfigRepository implements AiConfigRepository {
  readonly rows: AiConfig[] = []

  async find(businessId: string): Promise<AiConfig | null> {
    return this.rows.find((row) => row.businessId === businessId) ?? null
  }
}

export class InMemoryCatalogRepository implements ServiceCatalogRepository {
  readonly services: (ServiceCatalogRow & { businessId: string })[] = []
  readonly staff: (StaffRow & { businessId: string })[] = []

  async search(
    businessId: string,
    options: { query?: string | undefined; limit: number },
  ): Promise<ServiceSearch> {
    const active = this.services.filter((row) => row.businessId === businessId && row.isActive)
    const matched = options.query === undefined ? active : active.filter((row) => matches(row, options.query as string))

    return { rows: matched.slice(0, options.limit), totalCount: matched.length }
  }

  async find(businessId: string, serviceId: string): Promise<ServiceCatalogRow | null> {
    return this.services.find((row) => row.businessId === businessId && row.id === serviceId) ?? null
  }

  async findStaff(businessId: string, staffId: string): Promise<StaffRow | null> {
    return this.staff.find((row) => row.businessId === businessId && row.id === staffId) ?? null
  }
}

/**
 * Free-text service matching.
 *
 * Any content word of the query appearing in the name or description is a match — a
 * caller saying "I want a training session" must find "Personal Training Session".
 * Deliberately generous, because the *absence* of a match is what makes the agent refuse
 * to quote a price, and a stingy matcher would make it refuse for things the business
 * actually sells.
 */
function matches(row: ServiceCatalogRow, query: string): boolean {
  const haystack = `${row.name} ${row.description ?? ''}`.toLowerCase()
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2)
  if (words.length === 0) return true
  return words.some((word) => haystack.includes(word.slice(0, Math.max(4, word.length - 2))))
}

export class InMemoryToolInvocationRepository implements ToolInvocationRepository {
  readonly rows: (ToolInvocationRow & { businessId: string })[] = []

  async record(businessId: string, row: ToolInvocationRow): Promise<void> {
    // The unique index on idempotency_key, enforced. The executor relies on it: a second
    // row for the same key means the idempotency check upstream did not work.
    const clash = this.rows.find((existing) => existing.idempotencyKey === row.idempotencyKey)
    if (clash !== undefined) throw new Error(`duplicate idempotency_key ${row.idempotencyKey}`)
    this.rows.push({ ...row, businessId })
  }

  async findByIdempotencyKey(
    businessId: string,
    key: string,
  ): Promise<ToolInvocationRow | null> {
    return (
      this.rows.find((row) => row.businessId === businessId && row.idempotencyKey === key) ?? null
    )
  }

  async listForCall(businessId: string, callId: string): Promise<readonly ToolInvocationRow[]> {
    return this.rows.filter((row) => row.businessId === businessId && row.callId === callId)
  }
}

export interface EscalationEvent {
  readonly kind: 'transfer' | 'voicemail' | 'end_call'
  readonly businessId: string
  readonly callId: string
  readonly reason: string
  readonly detail: string | null
}

/**
 * The escalation channel, in memory.
 *
 * `available` is what a test flips to exercise failure ladder level 5: a transfer that
 * cannot happen must return `transferring: false` with a fallback, never an error, so
 * "talk to a person" still leads somewhere.
 */
export class InMemoryEscalation implements EscalationPort {
  readonly events: EscalationEvent[] = []
  available = true
  recordingEnabled = false

  async transfer(
    businessId: string,
    input: { callId: string; reason: string; contextSummary: string },
  ): Promise<TransferOutcome> {
    this.events.push({
      kind: 'transfer',
      businessId,
      callId: input.callId,
      reason: input.reason,
      detail: input.contextSummary,
    })

    if (!this.available) {
      return { transferring: false, toDescription: null, fallback: 'voicemail' }
    }
    return { transferring: true, toDescription: 'the front desk', fallback: null }
  }

  async voicemail(
    businessId: string,
    input: { callId: string; reason: string },
  ): Promise<VoicemailOutcome> {
    this.events.push({
      kind: 'voicemail',
      businessId,
      callId: input.callId,
      reason: input.reason,
      detail: null,
    })
    return {
      recording: this.recordingEnabled,
      promptToSpeak: 'Please leave your name and number and the team will call you back.',
    }
  }

  async endCall(
    businessId: string,
    input: { callId: string; reason: string; closingLine: string | null },
  ): Promise<void> {
    this.events.push({
      kind: 'end_call',
      businessId,
      callId: input.callId,
      reason: input.reason,
      detail: input.closingLine,
    })
  }
}
