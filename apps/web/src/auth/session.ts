/**
 * Database sessions, including for password sign-in.
 *
 * DEVIATION, and it is forced: Auth.js refuses to combine the Credentials provider with
 * `session.strategy = 'database'` — Credentials sign-in only ever mints a JWT. Phase 1
 * requires both email+password *and* database sessions, so password sign-in does not go
 * through Auth.js at all. It verifies the password itself and then writes exactly the
 * row the Prisma adapter would have written, under exactly the cookie Auth.js reads.
 *
 * The result is one session shape for both providers: one row in `sessions`, revocable
 * by deleting it, which is the property database sessions were wanted for.
 */

import { randomBytes } from 'node:crypto'
import { prisma } from '@nova/db'
import { SESSION_MAX_AGE_SECONDS } from './cookies'

export interface CreatedSession {
  readonly sessionToken: string
  readonly expires: Date
}

/** 256 bits from the CSPRNG. The token is the credential; there is nothing else to guess. */
function newSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

export async function createSession(userId: string): Promise<CreatedSession> {
  const expires = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000)
  const session = await prisma.session.create({
    data: { sessionToken: newSessionToken(), userId, expires },
    select: { sessionToken: true, expires: true },
  })
  return session
}

/**
 * Deletes one session. Idempotent: signing out twice, or with a cookie whose row is
 * already gone, is not an error.
 */
export async function destroySession(sessionToken: string): Promise<void> {
  await prisma.session.deleteMany({ where: { sessionToken } })
}

export interface ResolvedSession {
  readonly userId: string
  readonly email: string
  readonly name: string | null
  readonly expires: Date
}

/**
 * Resolves a session token to its user, or null. An expired row is deleted on sight
 * rather than left for a sweeper — the read already found it.
 */
export async function readSession(sessionToken: string): Promise<ResolvedSession | null> {
  const row = await prisma.session.findUnique({
    where: { sessionToken },
    select: { expires: true, user: { select: { id: true, email: true, name: true } } },
  })

  if (row === null) return null

  if (row.expires.getTime() <= Date.now()) {
    await destroySession(sessionToken)
    return null
  }

  return {
    userId: row.user.id,
    email: row.user.email,
    name: row.user.name,
    expires: row.expires,
  }
}

/** Revokes every session a user holds. Used after a password reset. */
export async function destroyAllSessions(userId: string): Promise<number> {
  const { count } = await prisma.session.deleteMany({ where: { userId } })
  return count
}
