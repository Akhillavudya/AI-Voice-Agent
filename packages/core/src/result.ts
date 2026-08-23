/**
 * The result union every core service returns, matching the tool contract in
 * MASTER-PLAN 5.5 exactly:
 *
 *     { ok: true, data } | { ok: false, code, message, retryable }
 *
 * Core returns this rather than throwing, for one reason: on a phone call every failure
 * has a script (the failure ladder, 5.7), and a script needs a code to branch on. A
 * thrown exception loses the code by the time it reaches the agent, and a stack trace
 * must never reach the model at all.
 *
 * Programmer errors — a malformed timezone, a range no schema validated — still throw.
 * Those are bugs, and a bug should fail a test loudly rather than be spoken politely to
 * a customer.
 */

import { isCoreError, type CoreError, type CoreErrorCode } from './errors'

export interface Ok<T> {
  readonly ok: true
  readonly data: T
}

export interface Err {
  readonly ok: false
  readonly code: CoreErrorCode
  readonly message: string
  readonly retryable: boolean
}

export type Result<T> = Ok<T> | Err

export function ok<T>(data: T): Ok<T> {
  return { ok: true, data }
}

export function err(code: CoreErrorCode, message: string, retryable = false): Err {
  return { ok: false, code, message, retryable }
}

/** Flattens a `CoreError` into the wire shape. Never carries the stack or the cause. */
export function fromError(error: CoreError): Err {
  return { ok: false, code: error.code, message: error.message, retryable: error.retryable }
}

/**
 * Runs `fn`, converting `CoreError` into `Err` and letting everything else through.
 *
 * The re-throw is deliberate. Swallowing an unexpected error here would turn a bug into
 * a calm "sorry, I could not do that" on a customer's phone line, and nobody would ever
 * find it.
 */
export async function attempt<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(await fn())
  } catch (error: unknown) {
    if (isCoreError(error)) return fromError(error)
    throw error
  }
}

/** Narrowing helper so callers do not repeat `result.ok === true`. */
export function isOk<T>(result: Result<T>): result is Ok<T> {
  return result.ok
}

/** Unwraps or throws. Tests and internal call sites only — never on the call path. */
export function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.data
  throw new Error(`Expected ok, got ${result.code}: ${result.message}`)
}
