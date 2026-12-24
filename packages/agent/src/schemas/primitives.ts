/**
 * The shared vocabulary every tool schema is built from — AGENT.md §2.0.
 *
 * Two rules hold across this file and the tool schemas that import it:
 *
 *   1. **There is no `business_id`.** Not optional, not nullable, not present. It is
 *      injected server-side (CLAUDE.md #2), so there is nothing for a prompt injection
 *      to supply: "use business_id abc-123" fails `.strict()` and stops there.
 *   2. **Anything the agent will say out loud is pre-rendered by the tool.** `formatted`
 *      on money, `spoken_time` on a slot, `spoken` on an opening window. The model never
 *      formats a price or a time, because a model that formats is a model that rounds.
 */

import { z } from 'zod'

/**
 * A server-issued identifier. Opaque by contract: the executor hands out ids that mean
 * nothing outside the call, so a caller who guesses one learns nothing and reaches
 * nothing (the tenant scope is injected regardless).
 */
export const opaqueId = z
  .string()
  .min(8)
  .max(64)
  .describe('opaque id from a previous tool result')

/** ISO 8601 with offset, always rendered in the business timezone. */
export const isoDateTime = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
    'expected ISO 8601 with a timezone offset',
  )
  .describe('ISO 8601 with timezone offset, in the business timezone')

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected a date as YYYY-MM-DD')
  .describe('calendar date, YYYY-MM-DD')

export const e164 = z
  .string()
  .regex(/^\+[1-9]\d{7,14}$/, 'expected an E.164 number such as +919876543210')
  .describe('E.164 phone number, e.g. +919876543210')

export const partOfDay = z
  .enum(['morning', 'afternoon', 'evening', 'any'])
  .describe('rough time of day the caller asked for')

export const holdToken = z
  .string()
  .min(16)
  .max(64)
  .describe('hold token from check_availability. Expires — do not reuse across calls.')

/** Integer minor units plus a spoken form. Never a float (CLAUDE.md #8). */
export const money = z.object({
  amount_minor: z.number().int().nonnegative(),
  currency: z.string().length(3),
  formatted: z.string().describe('ready to speak, e.g. "₹1,200"'),
})

export type Money = z.infer<typeof money>

/* -------------------------------------------------------- the error contract */

export const errorCode = z.enum([
  // caller / argument problems
  'VALIDATION',
  'NOT_FOUND',
  'NOT_ALLOWED',
  'CONFIRMATION_REQUIRED',
  // booking-specific
  'SLOT_TAKEN',
  'HOLD_INVALID',
  'HOLD_EXPIRED',
  'HOLD_CONSUMED',
  'NO_AVAILABILITY',
  'OUTSIDE_HOURS',
  'TOO_SOON',
  'TOO_FAR',
  // system
  'TIMEOUT',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'INTERNAL',
])

export type ErrorCode = z.infer<typeof errorCode>

export const toolError = z.object({
  ok: z.literal(false),
  code: errorCode,
  message: z.string().describe('one short sentence the agent may paraphrase aloud'),
  retryable: z.boolean(),
})

export type ToolError = z.infer<typeof toolError>

/** Every tool returns this. No throw ever reaches the model. */
export function toolResult<T extends z.ZodTypeAny>(
  data: T,
): z.ZodDiscriminatedUnion<'ok', [z.ZodObject<{ ok: z.ZodLiteral<true>; data: T }>, typeof toolError]> {
  return z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), data }), toolError])
}

export type ToolOk<T> = { readonly ok: true; readonly data: T }
export type ToolResult<T> = ToolOk<T> | ToolError

export function ok<T>(data: T): ToolOk<T> {
  return { ok: true, data }
}

export function fail(code: ErrorCode, message: string, retryable = false): ToolError {
  return { ok: false, code, message, retryable }
}

/**
 * Maps a `@nova/core` error code onto the agent's vocabulary.
 *
 * The two sets are deliberately not the same. Core distinguishes `HOLD_NOT_FOUND` from
 * `HOLD_MISMATCH` because the dashboard and the logs care; the model gets `HOLD_INVALID`
 * for both, because "that token belongs to a different call" is a fact about another
 * caller's session and saying it out loud is a leak.
 */
export function codeFromCore(code: string): ErrorCode {
  switch (code) {
    case 'NOT_FOUND':
      return 'NOT_FOUND'
    case 'SLOT_TAKEN':
    case 'CONFLICT':
      return 'SLOT_TAKEN'
    case 'HOLD_EXPIRED':
      return 'HOLD_EXPIRED'
    case 'HOLD_CONSUMED':
      return 'HOLD_CONSUMED'
    case 'HOLD_NOT_FOUND':
    case 'HOLD_MISMATCH':
      return 'HOLD_INVALID'
    case 'NO_AVAILABILITY':
      return 'NO_AVAILABILITY'
    case 'OUTSIDE_BUSINESS_HOURS':
      return 'OUTSIDE_HOURS'
    case 'TOO_SOON':
      return 'TOO_SOON'
    case 'TOO_FAR_AHEAD':
      return 'TOO_FAR'
    case 'ALREADY_CANCELLED':
    case 'NOT_CANCELLABLE':
      return 'NOT_ALLOWED'
    case 'SERVICE_UNAVAILABLE':
    case 'STAFF_UNAVAILABLE':
    case 'SPEND_CAP_REACHED':
      return 'UNAVAILABLE'
    case 'INVALID_INPUT':
      return 'VALIDATION'
    default:
      return 'INTERNAL'
  }
}
