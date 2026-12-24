/**
 * The media server's view of the environment, resolved once at boot.
 *
 * `assertEnv` is the first thing the entrypoint calls (CLAUDE.md, and `packages/config`
 * exists for exactly this): a misconfigured process must die before it can answer a
 * phone, with every problem listed at once, rather than on the first call that happens
 * to need the key.
 */

import { assertEnv, loadNearestEnvFile, type Env } from '@nova/config'

export interface VoiceConfig {
  readonly env: Env
  readonly port: number
  readonly host: string
  /** Hard caps from MASTER-PLAN 6.4 / VOICE.md §7.2. */
  readonly maxCallSeconds: number
  readonly maxToolCalls: number
  readonly maxConsecutiveSameTool: number
  readonly toolTimeoutMs: number
  /** The number the failure ladder reaches for when nothing else works. */
  readonly fallbackEscalationNumber: string | null
}

let cached: VoiceConfig | undefined

export function loadVoiceConfig(): VoiceConfig {
  if (cached !== undefined) return cached
  loadNearestEnvFile()
  const env = assertEnv()

  cached = {
    env,
    port: env.VOICE_PORT,
    host: env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1',
    maxCallSeconds: env.MAX_CALL_SECONDS,
    maxToolCalls: env.MAX_TOOL_CALLS_PER_CALL,
    maxConsecutiveSameTool: env.MAX_CONSECUTIVE_SAME_TOOL,
    toolTimeoutMs: env.TOOL_TIMEOUT_MS,
    fallbackEscalationNumber: env.ESCALATION_FALLBACK_NUMBER ?? null,
  }
  return cached
}

/** Test-only. */
export function resetVoiceConfig(): void {
  cached = undefined
}
