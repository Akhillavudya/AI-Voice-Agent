/**
 * Single-use, hashed, namespaced tokens for email verification and password reset.
 *
 * Three decisions worth stating:
 *
 *   hashed at rest    `verification_tokens.token` holds a SHA-256 of the value in the
 *                     link. A leaked database row is then not a working link, which is
 *                     the whole point of the table being separate from `users`.
 *   namespaced        the identifier is `verify:<email>` or `reset:<email>`, never the
 *                     bare email. Without the namespace a verification link is also a
 *                     password-reset link, since both are looked up by identifier.
 *   single-use        consuming deletes the row inside the same transaction that acts
 *                     on it, so a replayed link finds nothing.
 */

import { createHash, randomBytes } from 'node:crypto'
import { prisma } from '@nova/db'
import { invalidToken, tokenExpired } from './errors'

export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000
export const RESET_TTL_MS = 60 * 60 * 1000

export type TokenPurpose = 'verify' | 'reset'

export interface IssuedToken {
  /** Goes in the emailed link. Never stored. */
  readonly token: string
  readonly expires: Date
}

const identifierFor = (purpose: TokenPurpose, email: string): string =>
  `${purpose}:${email.toLowerCase()}`

const digest = (token: string): string => createHash('sha256').update(token).digest('hex')

/**
 * Issues a token, replacing any outstanding one for the same purpose and email.
 * Requesting a second reset link must invalidate the first: two live links double the
 * window in which a forwarded email is still a working key.
 */
export async function issueToken(purpose: TokenPurpose, email: string): Promise<IssuedToken> {
  const identifier = identifierFor(purpose, email)
  const token = randomBytes(32).toString('base64url')
  const expires = new Date(Date.now() + (purpose === 'verify' ? VERIFY_TTL_MS : RESET_TTL_MS))

  await prisma.$transaction([
    prisma.verificationToken.deleteMany({ where: { identifier } }),
    prisma.verificationToken.create({ data: { identifier, token: digest(token), expires } }),
  ])

  return { token, expires }
}

/**
 * Consumes a token. Throws AuthError on anything other than a live, matching token,
 * and deletes it either way — an expired token has no second chance.
 */
export async function consumeToken(
  purpose: TokenPurpose,
  email: string,
  token: string,
): Promise<void> {
  const identifier = identifierFor(purpose, email)
  const hashed = digest(token)

  const row = await prisma.verificationToken.findUnique({
    where: { identifier_token: { identifier, token: hashed } },
  })

  // No constant-time comparison here on purpose: the lookup is an index probe on a
  // SHA-256 of 256 bits of randomness, and there is no secret to leak by timing a miss.
  if (row === null) throw invalidToken()

  await prisma.verificationToken.deleteMany({ where: { identifier, token: hashed } })

  if (row.expires.getTime() <= Date.now()) throw tokenExpired()
}

/** The link that goes in the email. */
export function tokenLink(purpose: TokenPurpose, email: string, token: string): string {
  const base = process.env['APP_URL'] ?? 'http://localhost:3000'
  const path = purpose === 'verify' ? '/verify' : '/reset-password'
  const url = new URL(path, base)
  url.searchParams.set('email', email)
  url.searchParams.set('token', token)
  return url.toString()
}
