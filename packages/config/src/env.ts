/**
 * Zod-validated environment. Single source of truth for every variable the system
 * reads, and the only place `process.env` is allowed to be touched.
 *
 * Two rules make this file worth having:
 *
 *   1. It fails at boot, loudly, with every problem listed at once — not on the
 *      first request that happens to need a key, in production, during a call.
 *   2. Requirements are *conditional on the providers you selected*. In
 *      PROVIDER_MODE=mock nothing external is required, which is what makes
 *      "clone and run with zero API keys" true rather than aspirational.
 */

import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'

/* --------------------------------------------------------------- .env loading */

/**
 * Load a .env file into process.env, if one exists.
 *
 * Uses Node's built-in loader (>= 20.12) rather than a dependency. Values already
 * present in the real environment win — a container's injected secrets must never be
 * overwritten by a .env that happened to get copied into the image.
 *
 * Next.js and most task runners do this themselves; this exists for the standalone
 * entrypoints (apps/voice, apps/worker, `pnpm env:check`) that have no framework to
 * do it for them. Safe to call more than once.
 */
export function loadDotEnvFile(path = '.env'): boolean {
  const full = resolve(process.cwd(), path)
  if (!existsSync(full)) return false
  process.loadEnvFile(full)
  return true
}

/**
 * Walk up from `start` until a `.env` turns up, then load it.
 *
 * A pnpm workspace keeps one `.env` at the root, but packages run with their own
 * directory as CWD, so `loadDotEnvFile()` alone finds nothing for `packages/db`'s seed
 * or `apps/web`'s dev server. Returns the path it loaded, or undefined.
 */
export function loadNearestEnvFile(start: string = process.cwd()): string | undefined {
  let dir = resolve(start)

  for (;;) {
    const candidate = resolve(dir, '.env')
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate)
      return candidate
    }

    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/* ------------------------------------------------------------------ helpers */

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')

const port = z.coerce.number().int().min(1).max(65535)

const e164 = z.string().regex(/^\+[1-9]\d{7,14}$/, 'must be E.164, e.g. +919876543210')

const optionalString = z.string().trim().min(1).optional()

/**
 * A blank value means "unset", everywhere.
 *
 * `.env.example` lists every variable, most of them empty, because a commented-out
 * name is a name nobody discovers. Shells, Docker, Vercel, and Railway all happily
 * hand you `FOO=` for an unfilled field. Stripping blanks before validation is what
 * lets a `.default()` apply and an `.optional()` stay quiet, instead of every empty
 * line becoming "Invalid enum value ... received ''".
 */
function stripBlanks(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return raw
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim() === '') continue
    out[key] = value
  }
  return out
}

/* -------------------------------------------------------------- enumerations */

export const PROVIDER_MODES = ['mock', 'live'] as const
export const TELEPHONY_PROVIDERS = ['mock', 'exotel', 'twilio', 'plivo'] as const
export const SPEECH_ENGINES = ['mock', 'realtime', 'cascaded'] as const
export const LLM_PROVIDERS = ['mock', 'openai', 'anthropic'] as const
export const NOTIFY_PROVIDERS = ['mock', 'resend'] as const
export const BILLING_PROVIDERS = ['mock', 'razorpay'] as const
export const STORAGE_PROVIDERS = ['mock', 'r2'] as const

/* -------------------------------------------------------------- base schema */

const baseSchema = z.object({
  /* ---- runtime ---- */
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PROVIDER_MODE: z.enum(PROVIDER_MODES).default('mock'),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),

  /* ---- URLs ---- */
  APP_URL: z.string().url().default('http://localhost:3000'),
  VOICE_PUBLIC_URL: z.string().url().default('http://localhost:3001'),
  /** wss:// URL handed to the telephony provider in the answer response. */
  VOICE_WS_URL: z
    .string()
    .regex(/^wss?:\/\//, 'must start with ws:// or wss://')
    .default('ws://localhost:3001/call'),

  /* ---- data ---- */
  DATABASE_URL: z.string().min(1, 'required — Postgres 16 connection string'),
  /** Neon/pgBouncer: migrations need the unpooled endpoint. */
  DIRECT_URL: optionalString,
  REDIS_URL: optionalString,

  /* ---- auth ---- */
  AUTH_SECRET: z.string().min(32, 'must be at least 32 chars; use `openssl rand -base64 32`'),
  AUTH_URL: z.string().url().default('http://localhost:3000'),
  AUTH_GOOGLE_ID: optionalString,
  AUTH_GOOGLE_SECRET: optionalString,

  /* ---- service ports ---- */
  WEB_PORT: port.default(3000),
  VOICE_PORT: port.default(3001),
  WORKER_PORT: port.default(3002),

  /**
   * Signs the short-lived JWT that apps/web mints and apps/voice verifies when the
   * telephony provider opens the media WebSocket. Must match across both deploys.
   */
  VOICE_JWT_SECRET: z.string().min(32, 'must be at least 32 chars'),
  VOICE_JWT_TTL_SECONDS: z.coerce.number().int().min(10).max(300).default(60),

  /* ---- telephony ---- */
  TELEPHONY_PROVIDER: z.enum(TELEPHONY_PROVIDERS).optional(),
  EXOTEL_SID: optionalString,
  EXOTEL_SUBDOMAIN: z.string().trim().min(1).default('api.exotel.com'),
  EXOTEL_API_KEY: optionalString,
  EXOTEL_API_TOKEN: optionalString,
  EXOTEL_WEBHOOK_SECRET: optionalString,
  TWILIO_ACCOUNT_SID: optionalString,
  TWILIO_AUTH_TOKEN: optionalString,
  PLIVO_AUTH_ID: optionalString,
  PLIVO_AUTH_TOKEN: optionalString,

  /* ---- speech ---- */
  SPEECH_ENGINE: z.enum(SPEECH_ENGINES).optional(),
  OPENAI_API_KEY: optionalString,
  OPENAI_REALTIME_MODEL: z.string().trim().min(1).default('gpt-realtime-mini'),
  OPENAI_REALTIME_VOICE: z.string().trim().min(1).default('marin'),
  /** Cascaded engine (Phase 5). Indian-language coverage. */
  SARVAM_API_KEY: optionalString,
  DEEPGRAM_API_KEY: optionalString,
  CARTESIA_API_KEY: optionalString,
  ELEVENLABS_API_KEY: optionalString,

  /* ---- llm (summaries, intent, embeddings, eval caller) ---- */
  LLM_PROVIDER: z.enum(LLM_PROVIDERS).optional(),
  LLM_MODEL: z.string().trim().min(1).default('gpt-5-mini'),
  ANTHROPIC_API_KEY: optionalString,
  EMBEDDING_MODEL: z.string().trim().min(1).default('text-embedding-3-small'),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1536),

  /* ---- notifications ---- */
  NOTIFY_PROVIDER: z.enum(NOTIFY_PROVIDERS).optional(),
  RESEND_API_KEY: optionalString,
  EMAIL_FROM: z.string().trim().min(1).default('Nova Reception <hello@localhost>'),

  /* ---- billing ---- */
  BILLING_PROVIDER: z.enum(BILLING_PROVIDERS).optional(),
  RAZORPAY_KEY_ID: optionalString,
  RAZORPAY_KEY_SECRET: optionalString,
  RAZORPAY_WEBHOOK_SECRET: optionalString,

  /* ---- storage (recordings, exports) ---- */
  STORAGE_PROVIDER: z.enum(STORAGE_PROVIDERS).optional(),
  R2_ACCOUNT_ID: optionalString,
  R2_ACCESS_KEY_ID: optionalString,
  R2_SECRET_ACCESS_KEY: optionalString,
  R2_BUCKET: optionalString,
  R2_PUBLIC_URL: optionalString,

  /* ---- guardrails (MASTER-PLAN 6.4) ---- */
  MAX_CALL_SECONDS: z.coerce.number().int().min(30).max(3600).default(900),
  MAX_TOOL_CALLS_PER_CALL: z.coerce.number().int().min(1).max(200).default(25),
  MAX_CONSECUTIVE_SAME_TOOL: z.coerce.number().int().min(1).max(50).default(6),
  TOOL_TIMEOUT_MS: z.coerce.number().int().min(200).max(30000).default(3000),
  HOLD_TTL_SECONDS: z.coerce.number().int().min(30).max(600).default(120),
  DEFAULT_DAILY_MINUTE_CAP: z.coerce.number().int().positive().default(300),
  DEFAULT_DAILY_COST_CAP_MINOR: z.coerce.number().int().positive().default(200000),

  /* ---- retention (DPDP defaults, see docs/COMPLIANCE.md) ---- */
  RETENTION_TRANSCRIPT_DAYS: z.coerce.number().int().min(30).default(180),
  RETENTION_RECORDING_DAYS: z.coerce.number().int().min(7).default(90),
  RETENTION_AUDIT_LOG_DAYS: z.coerce.number().int().min(365).default(2555),

  /* ---- observability ---- */
  SENTRY_DSN: optionalString,
  OTEL_EXPORTER_OTLP_ENDPOINT: optionalString,

  /* ---- ops ---- */
  ADMIN_EMAILS: optionalString,
  ESCALATION_FALLBACK_NUMBER: e164.optional(),
  SEED_DEMO_DATA: bool.default('true'),
})

/* ---------------------------------------------------- conditional requirements */

type Base = z.infer<typeof baseSchema>

export interface ResolvedProviders {
  telephony: (typeof TELEPHONY_PROVIDERS)[number]
  speech: (typeof SPEECH_ENGINES)[number]
  llm: (typeof LLM_PROVIDERS)[number]
  notify: (typeof NOTIFY_PROVIDERS)[number]
  billing: (typeof BILLING_PROVIDERS)[number]
  storage: (typeof STORAGE_PROVIDERS)[number]
}

/**
 * Provider selectors default to `mock` unless PROVIDER_MODE=live. Setting one
 * explicitly overrides the mode — a developer can run everything mocked except
 * the LLM, and this file will then demand exactly that one key.
 */
function resolveProviders(v: Base): ResolvedProviders {
  const mock = v.PROVIDER_MODE === 'mock'
  return {
    telephony: v.TELEPHONY_PROVIDER ?? (mock ? 'mock' : 'exotel'),
    speech: v.SPEECH_ENGINE ?? (mock ? 'mock' : 'realtime'),
    llm: v.LLM_PROVIDER ?? (mock ? 'mock' : 'openai'),
    notify: v.NOTIFY_PROVIDER ?? (mock ? 'mock' : 'resend'),
    billing: v.BILLING_PROVIDER ?? (mock ? 'mock' : 'razorpay'),
    storage: v.STORAGE_PROVIDER ?? (mock ? 'mock' : 'r2'),
  }
}

const refinedSchema = baseSchema.superRefine((v, ctx) => {
  const p = resolveProviders(v)

  const required = (key: keyof Base, when: string): void => {
    if (v[key] === undefined || v[key] === null || v[key] === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `required when ${when}`,
      })
    }
  }

  if (p.telephony === 'exotel') {
    required('EXOTEL_SID', 'TELEPHONY_PROVIDER=exotel')
    required('EXOTEL_API_KEY', 'TELEPHONY_PROVIDER=exotel')
    required('EXOTEL_API_TOKEN', 'TELEPHONY_PROVIDER=exotel')
  }
  if (p.telephony === 'twilio') {
    required('TWILIO_ACCOUNT_SID', 'TELEPHONY_PROVIDER=twilio')
    required('TWILIO_AUTH_TOKEN', 'TELEPHONY_PROVIDER=twilio')
  }
  if (p.telephony === 'plivo') {
    required('PLIVO_AUTH_ID', 'TELEPHONY_PROVIDER=plivo')
    required('PLIVO_AUTH_TOKEN', 'TELEPHONY_PROVIDER=plivo')
  }

  if (p.speech === 'realtime') required('OPENAI_API_KEY', 'SPEECH_ENGINE=realtime')
  if (p.speech === 'cascaded' && !v.SARVAM_API_KEY && !v.DEEPGRAM_API_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['SARVAM_API_KEY'],
      message: 'SPEECH_ENGINE=cascaded needs SARVAM_API_KEY or DEEPGRAM_API_KEY for STT',
    })
  }

  if (p.llm === 'openai') required('OPENAI_API_KEY', 'LLM_PROVIDER=openai')
  if (p.llm === 'anthropic') required('ANTHROPIC_API_KEY', 'LLM_PROVIDER=anthropic')
  if (p.notify === 'resend') required('RESEND_API_KEY', 'NOTIFY_PROVIDER=resend')

  if (p.billing === 'razorpay') {
    required('RAZORPAY_KEY_ID', 'BILLING_PROVIDER=razorpay')
    required('RAZORPAY_KEY_SECRET', 'BILLING_PROVIDER=razorpay')
    required('RAZORPAY_WEBHOOK_SECRET', 'BILLING_PROVIDER=razorpay')
  }
  if (p.storage === 'r2') {
    required('R2_ACCOUNT_ID', 'STORAGE_PROVIDER=r2')
    required('R2_ACCESS_KEY_ID', 'STORAGE_PROVIDER=r2')
    required('R2_SECRET_ACCESS_KEY', 'STORAGE_PROVIDER=r2')
    required('R2_BUCKET', 'STORAGE_PROVIDER=r2')
  }

  /* Things that are merely inconvenient in dev and unacceptable in production. */
  if (v.NODE_ENV === 'production') {
    if (!v.REDIS_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REDIS_URL'],
        message: 'required in production (context cache, rate limits, BullMQ)',
      })
    }
    if (v.PROVIDER_MODE === 'mock') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['PROVIDER_MODE'],
        message: 'refusing to boot production with PROVIDER_MODE=mock',
      })
    }
    if (v.VOICE_WS_URL.startsWith('ws://')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['VOICE_WS_URL'],
        message: 'must be wss:// in production',
      })
    }
    if (v.AUTH_SECRET === v.VOICE_JWT_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['VOICE_JWT_SECRET'],
        message: 'must differ from AUTH_SECRET (different trust domains)',
      })
    }
  }

  if (v.AUTH_GOOGLE_ID && !v.AUTH_GOOGLE_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['AUTH_GOOGLE_SECRET'],
      message: 'required when AUTH_GOOGLE_ID is set',
    })
  }
})

export const envSchema = z.preprocess(stripBlanks, refinedSchema)

/* --------------------------------------------------------------- public type */

export type RawEnv = z.infer<typeof envSchema>

export type Env = RawEnv & {
  readonly providers: ResolvedProviders
  readonly isProduction: boolean
  readonly isMock: boolean
}

/* ------------------------------------------------------------------- errors */

export interface EnvIssue {
  readonly path: string
  readonly message: string
}

export class EnvValidationError extends Error {
  override readonly name = 'EnvValidationError'
  readonly issues: readonly EnvIssue[]

  constructor(issues: readonly EnvIssue[]) {
    super(
      `Invalid environment (${issues.length} problem${issues.length === 1 ? '' : 's'}):\n` +
        issues.map((i) => `  - ${i.path}: ${i.message}`).join('\n'),
    )
    this.issues = issues
  }
}

/* -------------------------------------------------------------------- loader */

export type EnvSource = Record<string, string | undefined>

/**
 * Pure: validates a source map and returns the resolved env. Throws
 * EnvValidationError listing *every* problem, never just the first.
 */
export function loadEnv(source: EnvSource): Env {
  const parsed = envSchema.safeParse(source)

  if (!parsed.success) {
    throw new EnvValidationError(
      parsed.error.issues.map((issue) => ({
        path: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    )
  }

  const value = parsed.data
  return Object.freeze({
    ...value,
    providers: resolveProviders(value),
    isProduction: value.NODE_ENV === 'production',
    isMock: value.PROVIDER_MODE === 'mock',
  })
}

let cached: Env | undefined

/** Memoised accessor. Throws EnvValidationError on bad config. */
export function getEnv(source: EnvSource = process.env): Env {
  cached ??= loadEnv(source)
  return cached
}

/** Test-only. Never call this from application code. */
export function resetEnvCache(): void {
  cached = undefined
}

/**
 * Boot guard. Call this as the first statement of every entrypoint (apps/voice
 * server, apps/worker, apps/web instrumentation), after loadDotEnvFile(). Prints a
 * readable report and exits non-zero rather than letting a half-configured process
 * accept a phone call.
 */
export function assertEnv(source: EnvSource = process.env): Env {
  try {
    return getEnv(source)
  } catch (error) {
    if (error instanceof EnvValidationError) {
      const lines = [
        '',
        '  x Nova Reception cannot start: the environment is invalid.',
        '',
        ...error.issues.map((i) => `      ${i.path.padEnd(28)} ${i.message}`),
        '',
        '    Copy .env.example to .env and fill in the values it asks for.',
        '    For a zero-API-key setup, keep PROVIDER_MODE=mock.',
        '',
      ]
      console.error(lines.join('\n'))
      process.exit(1)
    }
    throw error
  }
}
