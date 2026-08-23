/**
 * Typed errors and Postgres error-code predicates for the data layer.
 *
 * The predicates exist so that no code above this package ever types the string
 * '23P01'. A SQLSTATE is a database detail; `isExclusionViolation(e)` is a fact about
 * the domain — someone else took the slot.
 */

import { Prisma } from '@prisma/client'

/** Thrown when a tenant table is touched outside `withTenant`. */
export class TenantScopeError extends Error {
  override readonly name = 'TenantScopeError'
  readonly model: string
  readonly operation: string

  constructor(model: string, operation: string) {
    super(
      `${model}.${operation}() was called outside withTenant(). Every query against a ` +
        'tenant table must run inside a tenant scope so that app.business_id is set and ' +
        'the RLS policy can apply. Wrap the call: withTenant(businessId, (tx) => ...).',
    )
    this.model = model
    this.operation = operation
  }
}

/** Thrown when a nested `withTenant` names a different business. Always a bug. */
export class TenantScopeConflictError extends Error {
  override readonly name = 'TenantScopeConflictError'
  readonly outerBusinessId: string
  readonly innerBusinessId: string

  constructor(outerBusinessId: string, innerBusinessId: string) {
    super(
      `withTenant(${innerBusinessId}) was nested inside withTenant(${outerBusinessId}). ` +
        'One transaction cannot be scoped to two tenants; app.business_id is ' +
        'transaction-local and the inner scope would silently reuse the outer one.',
    )
    this.outerBusinessId = outerBusinessId
    this.innerBusinessId = innerBusinessId
  }
}

/** Thrown when a business id is not a UUID, before it reaches `set_config`. */
export class InvalidBusinessIdError extends Error {
  override readonly name = 'InvalidBusinessIdError'

  constructor(value: string) {
    super(`businessId must be a UUID, received ${JSON.stringify(value)}`)
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function assertBusinessId(value: string): void {
  if (!UUID_PATTERN.test(value)) throw new InvalidBusinessIdError(value)
}

/* --------------------------------------------------------------- SQLSTATEs */

/** `23P01 exclusion_violation` — the slot is taken. DATABASE.md §4.4. */
export const EXCLUSION_VIOLATION = '23P01' as const
/** `23505 unique_violation` — e.g. a replayed tool idempotency key. */
export const UNIQUE_VIOLATION = '23505' as const
/** `23514 check_violation` — e.g. the AI-disclosure floor on a greeting template. */
export const CHECK_VIOLATION = '23514' as const

/**
 * `PostgresError { code: "23P01", ... }` as it appears inside the message of a
 * PrismaClientUnknownRequestError. Anchored to the driver's own struct formatting
 * rather than to a bare five-character token, so it cannot match user data that
 * happens to be echoed back in a message.
 */
const SQLSTATE_IN_MESSAGE = /PostgresError \{[^}]*\bcode: "([0-9A-Z]{5})"/

function sqlState(error: unknown): string | undefined {
  // Three shapes reach callers, and the constraint tests fail on any one we miss:
  //
  //   P2010 (raw query)            SQLSTATE in meta.code
  //   PrismaClientUnknownRequest   SQLSTATE only in the message text — this is what a
  //                               typed create() hitting an exclusion constraint gives,
  //                               because Prisma has no mapped error for 23P01
  //   a driver error               SQLSTATE on .code
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as { code?: unknown } | undefined
    if (typeof meta?.code === 'string') return meta.code
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code
  }
  if (error instanceof Error) {
    const matched = SQLSTATE_IN_MESSAGE.exec(error.message)
    if (matched?.[1] !== undefined) return matched[1]
  }
  return undefined
}

/**
 * True for `appointments_no_overlap` / `slot_holds_no_overlap`.
 *
 * Maps to `{ ok: false, code: 'SLOT_TAKEN', retryable: false }`. Not retryable on
 * purpose: retrying the same slot fails identically. The agent apologises and calls
 * check_availability again (AGENT.md §5).
 */
export function isExclusionViolation(error: unknown): boolean {
  return sqlState(error) === EXCLUSION_VIOLATION
}

export function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return true
  return sqlState(error) === UNIQUE_VIOLATION
}

export function isCheckViolation(error: unknown): boolean {
  return sqlState(error) === CHECK_VIOLATION
}

/** True when Prisma could not find the row — the shape a cross-tenant read produces. */
export function isNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025'
}
