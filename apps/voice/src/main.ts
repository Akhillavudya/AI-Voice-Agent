/**
 * The process entrypoint.
 *
 * `assertEnv` first, always: a half-configured media server that boots and then fails on
 * the first call is worse than one that refuses to start, because the first call is a
 * real customer.
 */

import { loadVoiceConfig } from './config'
import { buildRuntime } from './deps'
import { buildServer } from './server'

async function main(): Promise<void> {
  const config = loadVoiceConfig()
  const runtime = await buildRuntime(config)
  const app = await buildServer({ config, runtime })

  const shutdown = (signal: string): void => {
    runtime.logger.info('shutting down', { signal })
    void app
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1))
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))

  await app.listen({ port: config.port, host: config.host })
  runtime.logger.info('nova-voice listening', {
    port: config.port,
    host: config.host,
    provider: runtime.provider.name,
    engine: runtime.engine.name,
    mode: config.env.PROVIDER_MODE,
    dev_call:
      config.env.isMock && !config.env.isProduction
        ? `http://localhost:${config.port}/dev/call`
        : null,
  })
}

void main().catch((error: unknown) => {
  console.error('nova-voice failed to start:', error)
  process.exit(1)
})
