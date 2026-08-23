'use server'

/**
 * Server actions for the auth forms.
 *
 * Every one of these is a plain `<form action={...}>` target: no client component, no
 * fetch, no JavaScript required. On failure they redirect back to the same page with an
 * `?error=CODE`, which the page renders in an `role="alert"`. That keeps the whole flow
 * working with JS disabled and keeps error text out of the URL.
 */

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { ZodError } from 'zod'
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
import { loadMemberships } from '@/auth/memberships'
import { landingPath, safeRedirect } from '@/auth/redirects'
import { SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS } from '@/auth/cookies'

/** Turns any thrown auth failure into a code the page knows how to render. */
function codeOf(error: unknown): string {
  if (error instanceof AuthError) return error.code
  if (error instanceof ZodError) return 'INVALID_INPUT'
  throw error
}

function back(path: string, code: string, extra: Record<string, string> = {}): never {
  const params = new URLSearchParams({ error: code, ...extra })
  redirect(`${path}?${params.toString()}`)
}

export async function signUpAction(formData: FormData): Promise<void> {
  const email = String(formData.get('email') ?? '')

  try {
    await signUp({
      name: formData.get('name'),
      email: formData.get('email'),
      password: formData.get('password'),
    })
  } catch (error) {
    back('/signup', codeOf(error))
  }

  // Always the same page, whether or not the address was already registered.
  redirect(`/verify?sent=1&email=${encodeURIComponent(email)}`)
}

export async function signInAction(formData: FormData): Promise<void> {
  const target = safeRedirect(formData.get('redirectTo')?.toString())
  let destination: string

  try {
    const { userId, session } = await signInWithPassword({
      email: formData.get('email'),
      password: formData.get('password'),
    })

    const jar = await cookies()
    jar.set(SESSION_COOKIE_NAME, session.sessionToken, {
      ...SESSION_COOKIE_OPTIONS,
      expires: session.expires,
    })

    destination = target === '/app' ? landingPath(await loadMemberships(userId)) : target
  } catch (error) {
    const code = codeOf(error)
    const email = String(formData.get('email') ?? '')
    back('/login', code, code === 'EMAIL_NOT_VERIFIED' ? { email } : {})
  }

  redirect(destination)
}

export async function signOutAction(): Promise<void> {
  const jar = await cookies()
  await signOut(jar.get(SESSION_COOKIE_NAME)?.value)
  jar.delete(SESSION_COOKIE_NAME)
  redirect('/login?signedout=1')
}

export async function verifyEmailAction(formData: FormData): Promise<void> {
  try {
    await verifyEmail({ email: formData.get('email'), token: formData.get('token') })
  } catch (error) {
    back('/verify', codeOf(error))
  }
  redirect('/login?verified=1')
}

export async function resendVerificationAction(formData: FormData): Promise<void> {
  try {
    await resendVerification({ email: formData.get('email') })
  } catch (error) {
    back('/verify', codeOf(error))
  }
  redirect('/verify?sent=1')
}

export async function requestPasswordResetAction(formData: FormData): Promise<void> {
  try {
    await requestPasswordReset({ email: formData.get('email') })
  } catch (error) {
    back('/forgot-password', codeOf(error))
  }
  redirect('/forgot-password?sent=1')
}

export async function resetPasswordAction(formData: FormData): Promise<void> {
  const email = String(formData.get('email') ?? '')
  const token = String(formData.get('token') ?? '')

  try {
    await resetPassword({
      email: formData.get('email'),
      token: formData.get('token'),
      password: formData.get('password'),
    })
  } catch (error) {
    back('/reset-password', codeOf(error), { email, token })
  }

  // Every session was revoked, including this browser's if it had one.
  redirect('/login?reset=1')
}
