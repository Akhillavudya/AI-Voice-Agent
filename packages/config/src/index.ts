/**
 * @nova/config — Zod-validated environment, shared tsconfig presets, shared ESLint
 * config. Imports no framework and no provider.
 */

export {
  assertEnv,
  getEnv,
  loadEnv,
  loadDotEnvFile,
  loadNearestEnvFile,
  resetEnvCache,
  envSchema,
  EnvValidationError,
  PROVIDER_MODES,
  TELEPHONY_PROVIDERS,
  SPEECH_ENGINES,
  LLM_PROVIDERS,
  NOTIFY_PROVIDERS,
  BILLING_PROVIDERS,
  STORAGE_PROVIDERS,
} from './env'

export type { Env, RawEnv, EnvSource, EnvIssue, ResolvedProviders } from './env'
