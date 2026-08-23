/**
 * Typed auth failures — CLAUDE.md "Errors: typed error classes, never bare strings".
 *
 * The `code` is what the UI switches on; the message is what a person reads. Codes are
 * deliberately coarse: `INVALID_CREDENTIALS` covers "no such user" and "wrong password"
 * alike, because distinguishing them hands an attacker a list of registered emails.
 */

export type AuthErrorCode =
  | 'INVALID_INPUT'
  | 'EMAIL_TAKEN'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_NOT_VERIFIED'
  | 'NO_PASSWORD_SET'
  | 'INVALID_TOKEN'
  | 'TOKEN_EXPIRED'
  | 'RATE_LIMITED'

export class AuthError extends Error {
  override readonly name = 'AuthError'
  readonly code: AuthErrorCode

  constructor(code: AuthErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

export const invalidCredentials = (): AuthError =>
  new AuthError('INVALID_CREDENTIALS', 'That email and password do not match an account.')

export const emailNotVerified = (): AuthError =>
  new AuthError(
    'EMAIL_NOT_VERIFIED',
    'Confirm your email address first. Check your inbox for the link we sent.',
  )

export const invalidToken = (): AuthError =>
  new AuthError('INVALID_TOKEN', 'That link is not valid. Request a new one.')

export const tokenExpired = (): AuthError =>
  new AuthError('TOKEN_EXPIRED', 'That link has expired. Request a new one.')
