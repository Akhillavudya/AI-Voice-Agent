/**
 * `pnpm env:check` — validate .env without booting anything.
 *
 * Run it in CI and before every deploy. It is the cheapest way to catch a missing
 * production key, and it is the only thing standing between a typo in
 * EXOTEL_API_TOKEN and a phone line that rings out.
 */

import { getEnv, loadDotEnvFile, EnvValidationError } from '../src/env'

loadDotEnvFile()

try {
  const env = getEnv()
  console.warn(
    [
      '',
      '  OK  Environment is valid.',
      '',
      `      NODE_ENV        ${env.NODE_ENV}`,
      `      PROVIDER_MODE   ${env.PROVIDER_MODE}`,
      `      telephony       ${env.providers.telephony}`,
      `      speech          ${env.providers.speech}`,
      `      llm             ${env.providers.llm}`,
      `      notify          ${env.providers.notify}`,
      `      billing         ${env.providers.billing}`,
      `      storage         ${env.providers.storage}`,
      '',
    ].join('\n'),
  )
} catch (error) {
  if (error instanceof EnvValidationError) {
    console.error(`\n  x ${error.message}\n`)
    process.exit(1)
  }
  throw error
}
