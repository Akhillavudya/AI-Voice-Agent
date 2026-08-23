/**
 * The session cookie, named and configured in one place.
 *
 * Auth.js would pick these defaults itself, but password sign-in cannot go through
 * Auth.js (see `session.ts`), so this app writes the same cookie from two code paths.
 * Naming it here — and passing it to NextAuth explicitly — is what stops those two
 * paths from drifting into two different cookies and a login that silently does
 * nothing.
 */

const secure = process.env['NODE_ENV'] === 'production'

/** Auth.js's own default names, restated so both writers agree. */
export const SESSION_COOKIE_NAME = secure ? '__Secure-authjs.session-token' : 'authjs.session-token'

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
  secure,
} as const
