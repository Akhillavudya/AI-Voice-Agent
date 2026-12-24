/**
 * What the tool layer needs injected.
 *
 * `packages/core` already declares repositories for everything on the booking path, and
 * this file does not restate them — it re-exports `CoreDeps` and adds only the five
 * things the agent needs that core has no business knowing about: the business profile
 * as a caller hears it, the `ai_configs` row, the service catalogue with descriptions,
 * the tool-invocation log, and the escalation channel (transfer, voicemail, hang up).
 *
 * Everything is an interface for the same reason it is in core: the eval harness runs
 * the *real* tool layer against an in-memory world (MASTER-PLAN 9.2), and mock mode runs
 * the same code with no database at all. If a handler reached for a Prisma client, both
 * would become fiction.
 */

import type { CoreDeps, ServiceRow, StaffRow, E164, Minor } from '@nova/core'

/* ------------------------------------------------------------- the business */

/** What `get_business_info` speaks, and what the prompt's business card is built from. */
export interface BusinessProfile {
  readonly businessId: string
  readonly name: string
  readonly slug: string
  readonly industry: string
  readonly description: string | null
  readonly address: string | null
  readonly publicPhone: E164 | null
  readonly website: string | null
  readonly timeZone: string
  readonly currency: string
  readonly locale: string
  readonly recordingEnabled: boolean
}

export interface BusinessProfileRepository {
  find(businessId: string): Promise<BusinessProfile | null>
  /** Used by the CLI and the eval harness to resolve `--business luxe-fitness`. */
  findBySlug(slug: string): Promise<BusinessProfile | null>
}

/* ------------------------------------------------------------- the ai config */

export type AgentPersona = 'friendly' | 'professional' | 'luxury' | 'casual' | 'concise'

/**
 * `ai_configs`, as the prompt builder needs it.
 *
 * `greetingTemplate` is quoted verbatim into `[DISCLOSURE]` and is validated at save
 * time to contain an AI disclosure (COMPLIANCE §2) — a business cannot configure the
 * disclosure away, so nothing downstream re-checks it.
 */
export interface AiConfig {
  readonly businessId: string
  readonly agentName: string
  readonly greetingTemplate: string
  readonly persona: AgentPersona
  readonly language: string
  readonly maxResponseWords: number
  readonly allowBooking: boolean
  readonly allowCancel: boolean
  readonly allowReschedule: boolean
  readonly escalationNumber: E164 | null
  readonly voicemailMessage: string
  readonly customInstructions: string | null
}

export interface AiConfigRepository {
  find(businessId: string): Promise<AiConfig | null>
}

/* ---------------------------------------------------------------- the catalogue */

/** A service as a caller hears it: core's row plus the description it never needed. */
export interface ServiceCatalogRow extends ServiceRow {
  readonly description: string | null
}

export interface ServiceSearch {
  readonly rows: readonly ServiceCatalogRow[]
  /** How many matched before `limit`. Feeds `truncated` so the agent can say "about thirty". */
  readonly totalCount: number
}

export interface ServiceCatalogRepository {
  search(
    businessId: string,
    options: { readonly query?: string | undefined; readonly limit: number },
  ): Promise<ServiceSearch>
  find(businessId: string, serviceId: string): Promise<ServiceCatalogRow | null>
  /** Names for appointment read-backs. Cross-tenant reads return null, as everywhere. */
  findStaff(businessId: string, staffId: string): Promise<StaffRow | null>
}

/* ------------------------------------------------------- the invocation log */

export type ToolStatus = 'ok' | 'error' | 'rejected'

/** One row of `tool_invocations` (MASTER-PLAN 4.1). Written for every attempt. */
export interface ToolInvocationRow {
  readonly callId: string
  readonly turnSeq: number
  readonly name: string
  /** As validated, after business_id injection. Never the raw model output. */
  readonly args: unknown
  readonly result: unknown
  readonly status: ToolStatus
  readonly errorCode: string | null
  readonly durationMs: number
  readonly idempotencyKey: string
}

export interface ToolInvocationRepository {
  record(businessId: string, row: ToolInvocationRow): Promise<void>
  /**
   * The idempotency check in AGENT.md §4 rule 6.
   *
   * The unique index on `idempotency_key` is the real enforcement; this read is the fast
   * path that returns the first result instead of executing twice. It is what stops a
   * model retry after a timeout from producing two appointments.
   */
  findByIdempotencyKey(businessId: string, key: string): Promise<ToolInvocationRow | null>
  listForCall(businessId: string, callId: string): Promise<readonly ToolInvocationRow[]>
}

/* ------------------------------------------------------------- escalation */

export interface TransferOutcome {
  readonly transferring: boolean
  /** "the front desk". Never the raw number — reading it out leaks a staff mobile. */
  readonly toDescription: string | null
  readonly fallback: 'voicemail' | 'lead' | 'none' | null
}

export interface VoicemailOutcome {
  readonly recording: boolean
  readonly promptToSpeak: string
}

/**
 * The three things that end an AI's involvement in a call.
 *
 * An interface rather than direct telephony calls because `apps/voice` owns the socket
 * and the eval harness owns nothing — both satisfy this, and the tool handlers cannot
 * tell which they are talking to.
 */
export interface EscalationPort {
  transfer(
    businessId: string,
    input: {
      readonly callId: string
      readonly reason: string
      readonly contextSummary: string
    },
  ): Promise<TransferOutcome>
  voicemail(
    businessId: string,
    input: { readonly callId: string; readonly reason: string },
  ): Promise<VoicemailOutcome>
  endCall(
    businessId: string,
    input: {
      readonly callId: string
      readonly reason: string
      readonly closingLine: string | null
    },
  ): Promise<void>
}

/* -------------------------------------------------------------- the bundle */

/**
 * Everything the tool layer can reach.
 *
 * Handlers take `AgentDeps` and pass narrow `Pick`s down into core, the same discipline
 * core uses internally: a function's type says which parts of the system it can touch.
 */
export interface AgentDeps extends CoreDeps {
  readonly profiles: BusinessProfileRepository
  readonly aiConfigs: AiConfigRepository
  readonly catalog: ServiceCatalogRepository
  readonly toolLog: ToolInvocationRepository
  readonly escalation: EscalationPort
}

export type { Minor }
