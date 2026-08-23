import Link from 'next/link'
import { signIn } from '@/auth'
import { signInAction } from '../actions'
import { errorMessage, one } from '../messages'

export const runtime = 'nodejs'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const googleEnabled = (process.env['AUTH_GOOGLE_ID'] ?? '').length > 0

export default async function LoginPage({ searchParams }: PageProps) {
  const params = await searchParams
  const error = errorMessage(one(params['error']))
  const verified = one(params['verified']) === '1'
  const reset = one(params['reset']) === '1'
  const signedOut = one(params['signedout']) === '1'
  const redirectTo = one(params['redirectTo']) ?? '/app'

  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>Sign in</h1>
        <p className="lede">Welcome back.</p>

        {error !== undefined && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}
        {verified && (
          <p className="alert alert--ok" role="status">
            Your email is confirmed. Sign in to continue.
          </p>
        )}
        {reset && (
          <p className="alert alert--ok" role="status">
            Your password has been changed. Sign in with the new one.
          </p>
        )}
        {signedOut && (
          <p className="alert alert--ok" role="status">
            You are signed out.
          </p>
        )}

        <form action={signInAction} noValidate>
          <input type="hidden" name="redirectTo" value={redirectTo} />

          <div className="field">
            <label htmlFor="email">Email address</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              inputMode="email"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
            <span className="hint">
              <Link href="/forgot-password">Forgot your password?</Link>
            </span>
          </div>

          <button type="submit">Sign in</button>
        </form>

        {googleEnabled && (
          <>
            <p className="divider">or</p>
            <form
              action={async () => {
                'use server'
                await signIn('google', { redirectTo })
              }}
            >
              <button className="button--secondary" type="submit">
                Continue with Google
              </button>
            </form>
          </>
        )}

        <p className="footnote">
          New to Nova? <Link href="/signup">Create an account</Link>
        </p>
      </div>
    </main>
  )
}
