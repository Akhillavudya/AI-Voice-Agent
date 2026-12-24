/**
 * Composition for apps/web. The one place in this app where a name becomes an
 * implementation.
 *
 * `packages/core` may import provider interfaces and never a concrete one; composition
 * happens in `apps/*`. Dashboard mutations go through the same core functions the
 * agent uses — `createHolds`, `rescheduleAppointment`, `cancelAppointment` — rather
 * than writing rows directly, because the hold pattern and the exclusion constraint
 * are what stop a double booking, and a dashboard that bypasses them is a dashboard
 * that can double-book.
 *
 * Deliberately module-scoped and lazy: Next compiles route handlers, server components
 * and server actions into separate layers, and building the repository set per request
 * would rebuild it several times for one page.
 */

import type { CoreDeps } from '@nova/core'
import { createAgentDataDeps, createCoreDeps } from '@nova/db/repositories'
import type { AgentDeps } from '@nova/agent'
import { getEnv } from '@nova/config'

type Provider = Parameters<typeof createCoreDeps>[0]['provider']

function providerName(): Provider {
  try {
    return getEnv().providers.telephony
  } catch {
    // Mock is the documented zero-key default (CLAUDE.md #5); a dashboard that will
    // not render because TELEPHONY_PROVIDER is unset helps nobody.
    return 'mock'
  }
}

let core: CoreDeps | undefined
let agent: Omit<AgentDeps, 'escalation'> | undefined

export function coreDeps(): CoreDeps {
  core ??= createCoreDeps({ provider: providerName() })
  return core
}

/**
 * Everything the agent needs except the escalation channel, which only a media server
 * can supply. The text test panel therefore cannot transfer a call — and says so
 * rather than pretending.
 */
export function agentDataDeps(): Omit<AgentDeps, 'escalation'> {
  agent ??= createAgentDataDeps({ provider: providerName() })
  return agent
}

/**
 * How long a dashboard hold lives. Ninety seconds is the phone-call number, chosen
 * because a caller decides in under a minute. A dashboard hold is consumed in the same
 * request that creates it, so it only has to survive one round trip.
 */
export const DASHBOARD_HOLD_TTL_MS = 30_000
