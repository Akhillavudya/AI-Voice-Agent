/**
 * Zod schemas for every auth boundary — CLAUDE.md #7.
 *
 * These parse *form data*, so every field arrives as a string and errors are shown
 * next to an input. Field names match the `name` attributes in the auth pages.
 */

import { z } from 'zod'

/**
 * Stored citext and compared case-insensitively by Postgres, so the only normalisation
 * here is trimming. Lowercasing would be a lie: `users.email` is citext, and pretending
 * otherwise in one place invites a second place that forgets.
 */
export const emailSchema = z
  .string()
  .trim()
  .min(1, 'Enter your email address')
  .max(254)
  .email('That does not look like an email address')

/**
 * Length over composition rules. NIST SP 800-63B dropped the character-class dance
 * because it produces P@ssw0rd1 and nothing else. bcrypt truncates at 72 bytes, so the
 * cap is enforced here rather than silently applied by the hash.
 */
export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(72, 'Use at most 72 characters')

export const signUpSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(120),
  email: emailSchema,
  password: passwordSchema,
})

export const signInSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(72),
  /** Where to land after a successful sign-in. Validated as a relative path in `redirects.ts`. */
  redirectTo: z.string().optional(),
})

export const requestPasswordResetSchema = z.object({ email: emailSchema })

export const resetPasswordSchema = z.object({
  token: z.string().min(1),
  email: emailSchema,
  password: passwordSchema,
})

export const verifyEmailSchema = z.object({
  token: z.string().min(1),
  email: emailSchema,
})

export type SignUpInput = z.infer<typeof signUpSchema>
export type SignInInput = z.infer<typeof signInSchema>
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>
