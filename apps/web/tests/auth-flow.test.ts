/**
 * The Phase 1 auth requirement: signup → verify → login → logout, against a real
 * database, plus the failure modes that make each step worth having.
 *
 * These call the functions in `src/auth/*` rather than driving a browser. Every rule
 * that matters — password verified before verification state, tokens single-use,
 * sessions revoked on reset — lives in those functions; the pages are `<form action>`
 * wrappers around them.
 */

import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '@nova/db'
import {
  requestPasswordReset,
  resendVerification,
  resetPassword,
  signInWithPassword,
  signOut,
  signUp,
  verifyEmail,
} from '@/auth/account'
import { AuthError } from '@/auth/errors'
import { readSession } from '@/auth/session'
import { issueToken } from '@/auth/tokens'

const PASSWORD = 'correct-horse-battery'
const created: string[] = []

/** A fresh address per test, so nothing depends on the order the file happens to run in. */
function freshEmail(label: string): string {
  const email = `${label}-${randomUUID()}@nova.test`
  created.push(email)
  return email
}

/** The plaintext token only ever exists in the returned link, so a test that needs one
 *  issues it rather than trying to reverse the SHA-256 stored in the table. */
async function verificationTokenFor(email: string): Promise<string> {
  const { token } = await issueToken('verify', email)
  return token
}

function tokenFromLink(link: string | undefined): string {
  return new URL(link ?? '').searchParams.get('token') ?? ''
}

afterAll(async () => {
  await prisma.user.deleteMany({ where: { email: { in: created } } })
  await prisma.verificationToken.deleteMany({
    where: {
      OR: created.flatMap((email) => [
        { identifier: `verify:${email}` },
        { identifier: `reset:${email}` },
      ]),
    },
  })
  await prisma.$disconnect()
})

describe('signup → verify → login → logout', () => {
  it('completes the whole flow', async () => {
    const email = freshEmail('flow')

    /* signup ---------------------------------------------------------------- */
    const { userId, verificationLink } = await signUp({
      name: 'Asha Barua',
      email,
      password: PASSWORD,
    })

    expect(userId).toBeTruthy()
    expect(verificationLink).toContain('/verify')

    const afterSignup = await prisma.user.findUniqueOrThrow({
      where: { email },
      select: { emailVerified: true, passwordHash: true },
    })
    expect(afterSignup.emailVerified).toBeNull()
    // The password is not recoverable from the row.
    expect(afterSignup.passwordHash).not.toBe(PASSWORD)
    expect(afterSignup.passwordHash?.startsWith('$2')).toBe(true)

    /* login, refused before verification ------------------------------------ */
    await expect(signInWithPassword({ email, password: PASSWORD })).rejects.toMatchObject({
      code: 'EMAIL_NOT_VERIFIED',
    })

    /* verify ----------------------------------------------------------------- */
    const link = new URL(verificationLink ?? '')
    const token = link.searchParams.get('token') ?? ''
    expect(link.searchParams.get('email')).toBe(email)

    await verifyEmail({ email, token })

    const verified = await prisma.user.findUniqueOrThrow({
      where: { email },
      select: { emailVerified: true },
    })
    expect(verified.emailVerified).toBeInstanceOf(Date)

    /* the link is single-use -------------------------------------------------- */
    await expect(verifyEmail({ email, token })).rejects.toMatchObject({ code: 'INVALID_TOKEN' })

    /* login -------------------------------------------------------------------- */
    const { session } = await signInWithPassword({ email, password: PASSWORD })
    expect(session.sessionToken).toHaveLength(43) // 32 random bytes, base64url

    const resolved = await readSession(session.sessionToken)
    expect(resolved?.userId).toBe(userId)
    expect(resolved?.email).toBe(email)

    const row = await prisma.session.findUnique({
      where: { sessionToken: session.sessionToken },
      select: { userId: true },
    })
    expect(row?.userId).toBe(userId)

    const loginStamp = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { lastLoginAt: true },
    })
    expect(loginStamp.lastLoginAt).toBeInstanceOf(Date)

    /* logout -------------------------------------------------------------------- */
    await signOut(session.sessionToken)

    expect(await readSession(session.sessionToken)).toBeNull()
    expect(await prisma.session.count({ where: { sessionToken: session.sessionToken } })).toBe(0)

    // Signing out twice is not an error; a stale cookie must not 500.
    await expect(signOut(session.sessionToken)).resolves.toBeUndefined()
  })
})

describe('signup', () => {
  it('does not reveal that an email is already registered', async () => {
    const email = freshEmail('dupe')

    const first = await signUp({ name: 'First', email, password: PASSWORD })
    const second = await signUp({ name: 'Impostor', email, password: 'a-different-password' })

    expect(second.userId).toBe(first.userId)
    // No second link was issued, and nothing about the existing account changed.
    expect(second.verificationLink).toBeUndefined()

    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      select: { name: true },
    })
    expect(user.name).toBe('First')
  })

  it('rejects a password under ten characters', async () => {
    const email = freshEmail('short')
    await expect(signUp({ name: 'Short', email, password: 'nine char' })).rejects.toThrow()
    expect(await prisma.user.count({ where: { email } })).toBe(0)
  })

  it('rejects a malformed email', async () => {
    await expect(
      signUp({ name: 'Bad', email: 'not-an-email', password: PASSWORD }),
    ).rejects.toThrow()
  })
})

describe('login', () => {
  let email: string

  beforeEach(async () => {
    email = freshEmail('login')
    const { verificationLink } = await signUp({ name: 'Login', email, password: PASSWORD })
    await verifyEmail({ email, token: tokenFromLink(verificationLink) })
  })

  it('refuses the wrong password', async () => {
    await expect(signInWithPassword({ email, password: 'not-the-password' })).rejects.toMatchObject(
      { code: 'INVALID_CREDENTIALS' },
    )
  })

  it('gives the same answer for an address that has no account', async () => {
    const attempt = signInWithPassword({
      email: `ghost-${randomUUID()}@nova.test`,
      password: PASSWORD,
    })
    await expect(attempt).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
  })

  it('checks the password before the verification state', async () => {
    // Otherwise EMAIL_NOT_VERIFIED tells a stranger which addresses have accounts.
    const unverified = freshEmail('unverified')
    await signUp({ name: 'Unverified', email: unverified, password: PASSWORD })

    await expect(
      signInWithPassword({ email: unverified, password: 'wrong-password-here' }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
  })

  it('issues a distinct session per sign-in', async () => {
    const a = await signInWithPassword({ email, password: PASSWORD })
    const b = await signInWithPassword({ email, password: PASSWORD })

    expect(a.session.sessionToken).not.toBe(b.session.sessionToken)
    expect(await prisma.session.count({ where: { userId: a.userId } })).toBe(2)

    // Signing out one device leaves the other signed in.
    await signOut(a.session.sessionToken)
    expect(await readSession(b.session.sessionToken)).not.toBeNull()
  })
})

describe('password reset', () => {
  it('sets a new password and revokes every existing session', async () => {
    const email = freshEmail('reset')
    const { verificationLink } = await signUp({ name: 'Reset', email, password: PASSWORD })
    await verifyEmail({ email, token: tokenFromLink(verificationLink) })

    const before = await signInWithPassword({ email, password: PASSWORD })
    expect(await readSession(before.session.sessionToken)).not.toBeNull()

    const { resetLink } = await requestPasswordReset({ email })

    const { revoked } = await resetPassword({
      email,
      token: tokenFromLink(resetLink),
      password: 'a-brand-new-password',
    })
    expect(revoked).toBe(1)

    // The session that existed before the reset is dead — that is the point of a reset.
    expect(await readSession(before.session.sessionToken)).toBeNull()

    await expect(signInWithPassword({ email, password: PASSWORD })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    })
    const after = await signInWithPassword({ email, password: 'a-brand-new-password' })
    expect(after.session.sessionToken).toBeTruthy()
  })

  it('is silent about addresses with no account', async () => {
    const result = await requestPasswordReset({ email: `nobody-${randomUUID()}@nova.test` })
    expect(result.resetLink).toBeUndefined()
  })

  it('will not accept a verification token as a reset token', async () => {
    // The namespace on the identifier is what stops this: both tokens live in one table.
    const email = freshEmail('crossuse')
    await signUp({ name: 'Cross', email, password: PASSWORD })
    const verifyToken = await verificationTokenFor(email)

    await expect(
      resetPassword({ email, token: verifyToken, password: 'another-good-password' }),
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN' })
  })

  it('refuses an expired token', async () => {
    const email = freshEmail('expired')
    await signUp({ name: 'Expired', email, password: PASSWORD })
    const { resetLink } = await requestPasswordReset({ email })

    await prisma.verificationToken.updateMany({
      where: { identifier: `reset:${email}` },
      data: { expires: new Date(Date.now() - 1000) },
    })

    await expect(
      resetPassword({
        email,
        token: tokenFromLink(resetLink),
        password: 'yet-another-password',
      }),
    ).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' })
  })

  it('invalidates the previous link when a second is requested', async () => {
    const email = freshEmail('reissue')
    await signUp({ name: 'Reissue', email, password: PASSWORD })

    const first = await requestPasswordReset({ email })
    const second = await requestPasswordReset({ email })

    const firstToken = tokenFromLink(first.resetLink)
    const secondToken = tokenFromLink(second.resetLink)
    expect(firstToken).not.toBe(secondToken)

    await expect(
      resetPassword({ email, token: firstToken, password: 'password-number-three' }),
    ).rejects.toBeInstanceOf(AuthError)
    await expect(
      resetPassword({ email, token: secondToken, password: 'password-number-three' }),
    ).resolves.toMatchObject({ revoked: 0 })
  })
})

describe('resending verification', () => {
  it('is silent for an address that is already verified', async () => {
    const email = freshEmail('already')
    const { verificationLink } = await signUp({ name: 'Already', email, password: PASSWORD })
    await verifyEmail({ email, token: tokenFromLink(verificationLink) })

    await resendVerification({ email })
    expect(await prisma.verificationToken.count({ where: { identifier: `verify:${email}` } })).toBe(
      0,
    )
  })

  it('issues a fresh token for an unverified address', async () => {
    const email = freshEmail('resend')
    await signUp({ name: 'Resend', email, password: PASSWORD })
    await resendVerification({ email })

    expect(await prisma.verificationToken.count({ where: { identifier: `verify:${email}` } })).toBe(
      1,
    )
  })
})
