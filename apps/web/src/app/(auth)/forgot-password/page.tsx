import Link from 'next/link'
import { requestPasswordResetAction } from '../actions'
import { errorMessage, one } from '../messages'

export const runtime = 'nodejs'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function ForgotPasswordPage({ searchParams }: PageProps) {
  const params = await searchParams
  const error = errorMessage(one(params['error']))
  const sent = one(params['sent']) === '1'

  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>Reset your password</h1>

        {error !== undefined && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}

        {sent ? (
          <>
            {/* Same answer for a known and an unknown address: the form must not become
                a way to test which emails have accounts. */}
            <p className="alert alert--ok" role="status">
              If that address has an account, a reset link is on its way. It expires in an hour.
            </p>
            <p className="hint">
              Running locally with <code>PROVIDER_MODE=mock</code>? The link is printed in the
              terminal running <code>pnpm dev</code>.
            </p>
          </>
        ) : (
          <>
            <p className="lede">We will email you a link to set a new one.</p>
            <form action={requestPasswordResetAction} noValidate>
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
              <button type="submit">Email me a link</button>
            </form>
          </>
        )}

        <p className="footnote">
          <Link href="/login">Back to sign in</Link>
        </p>
      </div>
    </main>
  )
}
