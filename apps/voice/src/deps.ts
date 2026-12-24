/**
 * Composition. The one place in `apps/voice` where a name becomes an implementation.
 *
 * `packages/core` may import provider *interfaces* and must never import a concrete one;
 * composition happens in `apps/*`. This is that file, and it is the reason
 * `PROVIDER_MODE=mock` and `PROVIDER_MODE=live` are the same code path with different
 * objects in it.
 *
 * The repositories are always the real Prisma ones, even in mock mode. That is
 * deliberate and it is what Phase 4's verification asks for: "book a real appointment,
 * see the row in Postgres". Mock mode means no *API keys* — no telephony account, no
 * model provider — not no database. The in-memory world in `@nova/agent/testing` exists
 * for the eval harness, where a database would make the golden set slow and flaky.
 */

import type { AgentDeps } from '@nova/agent'
import { createAgentDataDeps, createVoiceConfigRepository } from '@nova/db/repositories'
import { createSpeechEngine, type SpeechEngine } from '@nova/providers/speech'
import {
  createTelephonyProvider,
  type TelephonyProvider,
  type TelephonyProviderName,
} from '@nova/providers/telephony'
import type { SampleRate } from '@nova/providers/audio'
import type { VoiceConfig } from './config'
import { createLogger, type Logger } from './log'
import { ResilientCache, openCacheStore, withContextCache } from './session/context-cache'

export interface VoiceRuntime {
  readonly config: VoiceConfig
  readonly logger: Logger
  readonly provider: TelephonyProvider
  readonly engine: SpeechEngine
  readonly deps: Omit<AgentDeps, 'escalation'>
  readonly voiceConfigs: ReturnType<typeof createVoiceConfigRepository>
  /** The rate the engine wants. The resampler targets it from `provider.audioSpec`. */
  readonly engineSampleRate: SampleRate
  /** The 60-second business-context cache. Closed on shutdown. */
  readonly cache?: ResilientCache
}

export async function buildRuntime(config: VoiceConfig): Promise<VoiceRuntime> {
  const env = config.env
  const logger = createLogger(env.LOG_LEVEL, { service: 'nova-voice' })
  const providerName: TelephonyProviderName = env.providers.telephony

  const provider = createTelephonyProvider(providerName, {
    exotel: {
      webhookSecret: env.EXOTEL_WEBHOOK_SECRET,
      sid: env.EXOTEL_SID,
      apiKey: env.EXOTEL_API_KEY,
      apiToken: env.EXOTEL_API_TOKEN,
      subdomain: env.EXOTEL_SUBDOMAIN,
    },
    twilio: {
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      webhookUrl: `${env.APP_URL}/api/webhooks/voice/twilio`,
    },
  })

  const engine = createSpeechEngine(env.providers.speech, {
    mock: {},
    realtime: {
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_REALTIME_MODEL,
    },
  })

  // The mock engine synthesises at whatever it is asked for; the Realtime API is 24 kHz
  // in both directions and nothing else. Reading it from the engine name rather than from
  // a constant means adding the cascaded engine in Phase 5 does not need a change here.
  const engineSampleRate: SampleRate = env.providers.speech === 'mock' ? 16000 : 24000

  // Redis when it is there, per-process memory when it is not. A cache that cannot be
  // reached must never fail a call, so every operation on it reports a miss instead.
  const cache = new ResilientCache(
    await openCacheStore(env.REDIS_URL, (error) =>
      logger.warn('context cache unavailable', { error: String(error) }),
    ),
    (error) => logger.warn('context cache read failed', { error: String(error) }),
  )

  return {
    config,
    logger,
    provider,
    engine,
    deps: withContextCache(createAgentDataDeps({ provider: providerName }), cache),
    voiceConfigs: createVoiceConfigRepository(),
    engineSampleRate,
    cache,
  }
}
