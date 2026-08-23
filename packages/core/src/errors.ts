/**
 * Typed errors for @nova/core. CLAUDE.md: "Errors — typed error classes, never bare
 * strings."
 *
 * Two populations live here and they are not the same thing:
 *
 *   - `CoreError` subclasses are *expected domain outcomes* that a caller converts into
 *     a `ToolResult`. Every one carries a `code` the agent layer can branch on and a
 *     `message` that is safe to say out loud to a caller on the phone.
 *   - The `Invalid*Error` classes are *programmer errors*: malformed local times, bad
 *     timezones, a range the caller never validated. They mean a boundary schema is
 *     missing, and they should crash a test rather than reach a phone line.
 */

/**
 * The closed set of failure codes core can produce.
 *
 * Kept as a union of literals rather than an enum so it crosses the Zod boundary in
 * packages/agent unchanged, and so an unhandled case is a type error at the call site.
 */
export type CoreErrorCode =
  | 'NOT_FOUND'
  | 'SLOT_TAKEN'
  | 'HOLD_EXPIRED'
  | 'HOLD_CONSUMED'
  | 'HOLD_NOT_FOUND'
  | 'HOLD_MISMATCH'
  | 'NO_AVAILABILITY'
  | 'OUTSIDE_BUSINESS_HOURS'
  | 'TOO_SOON'
  | 'TOO_FAR_AHEAD'
  | 'ALREADY_CANCELLED'
  | 'NOT_CANCELLABLE'
  | 'SERVICE_UNAVAILABLE'
  | 'STAFF_UNAVAILABLE'
  | 'SPEND_CAP_REACHED'
  | 'INVALID_INPUT'
  | 'CONFLICT'

/** Base class. `retryable` tells the agent whether calling again could ever help. */
export abstract class CoreError extends Error {
  abstract readonly code: CoreErrorCode
  /**
   * False means "the same call will fail identically". SLOT_TAKEN is the canonical
   * example: retrying the same slot is guaranteed to fail, so the agent must go back to
   * check_availability instead (MASTER-PLAN 5.4 step 5).
   */
  readonly retryable: boolean = false

  protected constructor(message: string) {
    super(message)
    this.name = new.target.name
  }
}

/**
 * The row does not exist, or exists under another tenant.
 *
 * There is deliberately no `ForbiddenError` in this package. A cross-tenant read
 * returns not-found because "forbidden" confirms the row exists (MASTER-PLAN 4.4).
 */
export class NotFoundError extends CoreError {
  readonly code = 'NOT_FOUND' as const
  readonly entity: string
  readonly id: string

  constructor(entity: string, id: string) {
    super(`${entity} not found`)
    this.entity = entity
    this.id = id
  }
}

/** The exclusion constraint fired: someone else booked the slot first. */
export class SlotTakenError extends CoreError {
  readonly code = 'SLOT_TAKEN' as const

  constructor(message = 'That time was just booked.') {
    super(message)
  }
}

/** The hold's TTL elapsed between check_availability and book_appointment. */
export class HoldExpiredError extends CoreError {
  readonly code = 'HOLD_EXPIRED' as const
  readonly expiresAt: Date

  constructor(expiresAt: Date) {
    super('That time is no longer being held.')
    this.expiresAt = expiresAt
  }
}

/** The hold was already turned into an appointment. A model retry, usually. */
export class HoldConsumedError extends CoreError {
  readonly code = 'HOLD_CONSUMED' as const
  readonly consumedAt: Date

  constructor(consumedAt: Date) {
    super('That time has already been booked.')
    this.consumedAt = consumedAt
  }
}

/** No hold with that token, in this tenant. Not-found rather than forbidden. */
export class HoldNotFoundError extends CoreError {
  readonly code = 'HOLD_NOT_FOUND' as const

  constructor() {
    super('That time is no longer being held.')
  }
}

/**
 * The hold exists but belongs to a different call, or a different service than the one
 * being booked. Either way the token is not usable here, and saying which would leak
 * another call's state.
 */
export class HoldMismatchError extends CoreError {
  readonly code = 'HOLD_MISMATCH' as const
  readonly reason: 'call' | 'service'

  constructor(reason: 'call' | 'service') {
    super('That time is no longer being held.')
    this.reason = reason
  }
}

/** The appointment is already cancelled; cancelling again is a no-op, not an error. */
export class AlreadyCancelledError extends CoreError {
  readonly code = 'ALREADY_CANCELLED' as const

  constructor() {
    super('That appointment is already cancelled.')
  }
}

/** Completed and no-show appointments are history. They cannot be moved or cancelled. */
export class NotCancellableError extends CoreError {
  readonly code = 'NOT_CANCELLABLE' as const
  readonly status: string

  constructor(status: string) {
    super('That appointment can no longer be changed.')
    this.status = status
  }
}

/** The service is inactive, soft-deleted, or has no staff who can perform it. */
export class ServiceUnavailableError extends CoreError {
  readonly code = 'SERVICE_UNAVAILABLE' as const

  constructor(message = 'That service is not currently bookable.') {
    super(message)
  }
}

/** The named staff member cannot perform the service, or is inactive. */
export class StaffUnavailableError extends CoreError {
  readonly code = 'STAFF_UNAVAILABLE' as const

  constructor(message = 'That person is not available for this service.') {
    super(message)
  }
}

/** The daily minute or cost cap is spent. MASTER-PLAN 6.4. */
export class SpendCapReachedError extends CoreError {
  readonly code = 'SPEND_CAP_REACHED' as const
  readonly reason: 'minutes' | 'cost' | 'manual'

  constructor(reason: 'minutes' | 'cost' | 'manual') {
    super('The service is temporarily unavailable.')
    this.reason = reason
  }
}

/** A boundary schema should have caught this. Reaching core means one is missing. */
export class InvalidInputError extends CoreError {
  readonly code = 'INVALID_INPUT' as const
  readonly field: string

  constructor(field: string, detail: string) {
    super(`${field}: ${detail}`)
    this.field = field
  }
}

/* -------------------------------------------------------- programmer errors */

export class InvalidLocalTimeError extends Error {
  override readonly name = 'InvalidLocalTimeError'

  constructor(value: string) {
    super(`Expected a local time as 'HH:mm' or 'HH:mm:ss', received ${JSON.stringify(value)}`)
  }
}

export class InvalidLocalDateError extends Error {
  override readonly name = 'InvalidLocalDateError'

  constructor(value: string) {
    super(`Expected a local date as 'yyyy-MM-dd', received ${JSON.stringify(value)}`)
  }
}

export class InvalidTimeZoneError extends Error {
  override readonly name = 'InvalidTimeZoneError'

  constructor(value: string) {
    super(
      `${JSON.stringify(value)} is not an IANA timezone this runtime knows. ` +
        'businesses.timezone must be a zone id such as "Asia/Kolkata".',
    )
  }
}

/** True for the domain errors, false for bugs. Used by the core->tool adapter. */
export function isCoreError(error: unknown): error is CoreError {
  return error instanceof CoreError
}
