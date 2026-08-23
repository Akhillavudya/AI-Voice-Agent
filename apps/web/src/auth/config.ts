/**
 * Auth.js v5 configuration: Google OAuth over database sessions.
 *
 * Email+password is not a provider here — Auth.js only issues JWTs for the Credentials
 * provider, and Phase 1 requires database sessions. Password sign-in writes the same
 * `sessions` row directly (see `session.ts`), so both routes end up in one table and one
 * cookie, which is named here so the two writers cannot drift apart.
 */

import type { NextAuthConfig } from 'next-auth'
import Google from 'next-auth/providers/google'
import { PrismaAdapter } from '@auth/prisma-adapter'
import { prisma } from '@nova/db'
import { SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS, SESSION_MAX_AGE_SECONDS } from './cookies'
import { loadMemberships } from './memberships'

/**
 * The adapter is typed against a bare PrismaClient; ours carries the tenant-guard
 * extension, so the shapes differ. The cast is over the *extension*, not over
 * correctness: every table the adapter touches — users, accounts, sessions,
 * verification_tokens — is an identity table the guard deliberately does not scope.
 */
type AdapterPrisma = Parameters<typeof PrismaAdapter>[0]

const adapter = PrismaAdapter(prisma as unknown as AdapterPrisma)

const googleConfigured =
  typeof process.env['AUTH_GOOGLE_ID'] === 'string' && process.env['AUTH_GOOGLE_ID'].length > 0

export const authConfig: NextAuthConfig = {
  adapter,
  session: { strategy: 'database', maxAge: SESSION_MAX_AGE_SECONDS },
  // Zero API keys must still boot (CLAUDE.md #5): with no Google credentials the app
  // runs with password auth alone rather than throwing at import time.
  providers: googleConfigured ? [Google] : [],
  pages: {
    signIn: '/login',
    error: '/login',
    verifyRequest: '/verify',
  },
  cookies: {
    sessionToken: { name: SESSION_COOKIE_NAME, options: SESSION_COOKIE_OPTIONS },
  },
  callbacks: {
    /**
     * The session the app sees. `user.id` and the memberships list are what every
     * dashboard request needs, and fetching them here means one query per request
     * instead of one per component that wondered.
     */
    async session({ session, user }) {
      session.user.id = user.id
      session.memberships = await loadMemberships(user.id)
      return session
    },
  },
  events: {
    /**
     * Google has already proven the address. Without this the account stays
     * `email_verified_at IS NULL`, and a later password reset on the same address
     * would look like a first verification.
     */
    async linkAccount({ user }) {
      if (user.id === undefined) return
      await prisma.user.update({
        where: { id: user.id },
        data: { emailVerified: new Date() },
      })
    },
  },
  trustHost: true,
}
