/**
 * Error codes → the sentence a person reads.
 *
 * The codes travel in the URL because the forms are plain HTML posts; the text stays
 * here so it is written once and can be translated in one place later.
 */

export const ERROR_MESSAGES: Record<string, string> = {
  INVALID_INPUT: 'Check the fields below and try again.',
  INVALID_CREDENTIALS: 'That email and password do not match an account.',
  EMAIL_NOT_VERIFIED: 'Confirm your email address first — check your inbox for the link.',
  INVALID_TOKEN: 'That link is not valid. Request a new one below.',
  TOKEN_EXPIRED: 'That link has expired. Request a new one below.',
  EMAIL_TAKEN: 'Check the fields below and try again.',
  NO_PASSWORD_SET: 'That account signs in with Google.',
  RATE_LIMITED: 'Too many attempts. Wait a minute and try again.',
  Configuration: 'Sign-in is misconfigured on the server. Tell an administrator.',
  AccessDenied: 'That sign-in was refused.',
  Verification: 'That link is not valid or has already been used.',
}

export function errorMessage(code: string | undefined): string | undefined {
  if (code === undefined) return undefined
  return ERROR_MESSAGES[code] ?? 'Something went wrong. Try again.'
}

/** searchParams values arrive as `string | string[] | undefined`. */
export function one(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0]
  return value
}
