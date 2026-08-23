/**
 * The Auth.js singleton. Import `auth` from here; never construct NextAuth twice.
 *
 * `auth()` reads the session cookie and resolves it against the `sessions` table, so it
 * requires the Node runtime. Any route or middleware that calls it must declare
 * `export const runtime = 'nodejs'`.
 */

import NextAuth from 'next-auth'
import { authConfig } from './config'

export const { handlers, auth, signIn, signOut: signOutWithAuthJs } = NextAuth(authConfig)

export { authConfig }
export * from './errors'
export * from './schemas'
export * from './memberships'
export { SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS, SESSION_MAX_AGE_SECONDS } from './cookies'
