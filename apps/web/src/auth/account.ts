/**
 * Account lifecycle: sign up, verify, sign in, reset. Framework-free on purpose — every
 * function here takes plain values and returns plain values, so the flow is tested
 * end to end without a running Next server or a browser.
 *
 * The server actions in `src/app/(auth)/actions.ts` are thin wrappers that parse a
 * FormData, call one of these, and set or clear a cookie.
 */

import { prisma } from '@nova/db'
import { Prisma } from '@nova/db'
import { AuthError, emailNotVerified, invalidCredentials } from './errors'
import { hashPassword, verifyPassword } from './password'
import { consumeToken, issueToken, tokenLink } from './tokens'
import { sendAuthEmail } from './mailer'
import { createSession, destroyAllSessions, destroySession } from './session'
import type { CreatedSession } from './session'
import {
  requestPasswordResetSchema,
  resetPasswordSchema,
  signInSchema,
  signUpSchema,
  verifyEmailSchema,
} from './schemas'

export interface SignUpResult {
  readonly userId: string
  /** Present only when the caller is allowed to see it — never in production. */
  readonly verificationLink?: string
}

/**
 * Creates an unverified account and emails the verification link.
 *
 * Signing up with an email that already exists returns the same shape as a fresh
 * signup and sends nothing. Anything else is an account-existence oracle: "that email
 * is taken" on a public form is a list of your customers.
 */
export async function signUp(input: unknown): Promise<SignUpResult> {
  const { name, email, password } = signUpSchema.parse(input)

  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } })
  if (existing !== null) {
    return { userId: existing.id }
  }

  const passwordHash = await hashPassword(password)

  try {
    const user = await prisma.user.create({
      data: { name, email, passwordHash },
      select: { id: true },
    })

    const { token } = await issueToken('verify', email)
    const link = tokenLink('verify', email, token)
    await sendAuthEmail('verify-email', email, link)

    return { userId: user.id, verificationLink: link }
  } catch (error) {
    // Lost the race against a concurrent signup with the same email. Same answer.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const raced = await prisma.user.findUniqueOrThrow({
        where: { email },
        select: { id: true },
      })
      return { userId: raced.id }
    }
    throw error
  }
}

/** Marks the address verified. Idempotent only in the sense that the token is single-use. */
export async function verifyEmail(input: unknown): Promise<{ userId: string }> {
  const { email, token } = verifyEmailSchema.parse(input)

  await consumeToken('verify', email, token)

  const user = await prisma.user.update({
    where: { email },
    data: { emailVerified: new Date() },
    select: { id: true },
  })

  return { userId: user.id }
}

/** Re-sends a verification link. Silent for unknown or already-verified addresses. */
export async function resendVerification(input: unknown): Promise<void> {
  const { email } = requestPasswordResetSchema.parse(input)

  const user = await prisma.user.findUnique({
    where: { email },
    select: { emailVerified: true },
  })
  if (user === null || user.emailVerified !== null) return

  const { token } = await issueToken('verify', email)
  await sendAuthEmail('verify-email', email, tokenLink('verify', email, token))
}

export interface SignInResult {
  readonly userId: string
  readonly session: CreatedSession
}

/**
 * Verifies a password and opens a database session.
 *
 * Order matters: the password is checked *before* the verification state, so that an
 * unverified-email response is only ever given to someone who already knows the
 * password. Otherwise EMAIL_NOT_VERIFIED enumerates accounts.
 */
export async function signInWithPassword(input: unknown): Promise<SignInResult> {
  const { email, password } = signInSchema.parse(input)

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, passwordHash: true, emailVerified: true },
  })

  const ok = await verifyPassword(password, user?.passwordHash ?? null)
  if (user === null || !ok) throw invalidCredentials()
  if (user.emailVerified === null) throw emailNotVerified()

  const session = await createSession(user.id)
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })

  return { userId: user.id, session }
}

export async function signOut(sessionToken: string | undefined): Promise<void> {
  if (sessionToken === undefined) return
  await destroySession(sessionToken)
}

/**
 * Emails a reset link. Always reports success — see `signUp` for why.
 * An OAuth-only account gets a link too: setting a password on it is legitimate.
 */
export async function requestPasswordReset(input: unknown): Promise<{ resetLink?: string }> {
  const { email } = requestPasswordResetSchema.parse(input)

  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } })
  if (user === null) return {}

  const { token } = await issueToken('reset', email)
  const link = tokenLink('reset', email, token)
  await sendAuthEmail('reset-password', email, link)

  return { resetLink: link }
}

/**
 * Sets a new password and revokes every existing session.
 *
 * The revocation is the point of the feature. A password reset that leaves the
 * attacker's session alive resets nothing.
 */
export async function resetPassword(input: unknown): Promise<{ userId: string; revoked: number }> {
  const { email, token, password } = resetPasswordSchema.parse(input)

  await consumeToken('reset', email, token)

  const passwordHash = await hashPassword(password)
  const user = await prisma.user.update({
    where: { email },
    data: {
      passwordHash,
      // Holding the reset link proves control of the mailbox, which is what verification
      // was asking for. A user who never clicked the first link is now verified.
      emailVerified: new Date(),
    },
    select: { id: true },
  })

  const revoked = await destroyAllSessions(user.id)
  return { userId: user.id, revoked }
}

export { AuthError }
