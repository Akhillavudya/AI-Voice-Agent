/**
 * The Prisma-backed implementations of every port in `@nova/core/ports` and the four
 * data ports in `@nova/agent`.
 *
 * They live here rather than in `apps/voice` for the reason the directory rules give:
 * this is the only package allowed to construct a Prisma client, and an adapter is
 * exactly a Prisma query with the column names translated. `apps/voice` and `apps/web`
 * both need the same set, and a second copy in either would drift.
 *
 * The `@nova/agent` import is type-only. There is no runtime dependency and no cycle —
 * `agent` depends on `core`, `db` depends on both, and nothing depends on `db`.
 *
 * The one port deliberately *not* here is `EscalationPort`. Transferring a call and
 * taking a voicemail are things the media server does with a live socket, not things a
 * database does, and `apps/voice` implements it.
 */

import type { AgentDeps } from '@nova/agent'
import type { CoreDeps } from '@nova/core'
import {
  prismaClock,
  prismaIds,
  prismaTokens,
  prismaUnitOfWork,
  type RepositoryOptions,
} from './common'
import {
  aiConfigRepository,
  businessRepository,
  catalogRepository,
  phoneNumberRepository,
  profileRepository,
  scheduleRepository,
  voiceConfigRepository,
} from './schedule'
import {
  appointmentRepository,
  customerRepository,
  holdRepository,
  leadRepository,
} from './booking'
import {
  auditRepository,
  callRepository,
  consentRepository,
  knowledgeRepository,
  spendGuardRepository,
  subscriptionRepository,
  toolInvocationRepository,
  transcriptRepository,
  usageRepository,
  type CallRepositoryOptions,
} from './calls'

export * from './common'
export * from './schedule'
export * from './booking'
export * from './calls'

export interface RepositoriesOptions extends RepositoryOptions {
  /** Written to `calls.provider`. One process serves one telephony provider. */
  readonly provider: CallRepositoryOptions['provider']
}

/** Everything `packages/core` needs, over Postgres. */
export function createCoreDeps(options: RepositoriesOptions): CoreDeps {
  return {
    clock: prismaClock,
    ids: prismaIds,
    tokens: prismaTokens,
    unitOfWork: prismaUnitOfWork(options),
    businesses: businessRepository(options),
    schedule: scheduleRepository(options),
    holds: holdRepository(options),
    appointments: appointmentRepository(options),
    customers: customerRepository(options),
    leads: leadRepository(options),
    calls: callRepository(options),
    transcripts: transcriptRepository(options),
    phoneNumbers: phoneNumberRepository(options),
    knowledge: knowledgeRepository(options),
    usage: usageRepository(options),
    subscriptions: subscriptionRepository(options),
    spendGuards: spendGuardRepository(options),
    audit: auditRepository(options),
    consent: consentRepository(options),
  }
}

/**
 * `AgentDeps` minus the escalation channel, which only a media server can supply.
 *
 * Returned without it rather than with a no-op: a silent no-op escalation is a call that
 * says "connecting you now" and then hangs up, and that is not a failure anybody would
 * find in a log.
 */
export function createAgentDataDeps(
  options: RepositoriesOptions,
): Omit<AgentDeps, 'escalation'> {
  return {
    ...createCoreDeps(options),
    profiles: profileRepository(options),
    aiConfigs: aiConfigRepository(options),
    catalog: catalogRepository(options),
    toolLog: toolInvocationRepository(options),
  }
}

/** The voice-only slice of `ai_configs`: voice id, speaking rate, escalation number. */
export function createVoiceConfigRepository(
  options: RepositoryOptions = {},
): ReturnType<typeof voiceConfigRepository> {
  return voiceConfigRepository(options)
}
