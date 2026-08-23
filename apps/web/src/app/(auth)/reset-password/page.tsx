import Link from 'next/link'
import { resetPasswordAction } from '../actions'
import { errorMessage, one } from '../messages'

export const runtime = 'nodejs'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function ResetPasswordPage({ searchParams }: PageProps) {
  const params = await searchParams
  const error = errorMessage(one(params['error']))
  const email = one(params['email'])
  const token = one(params['token'])

  if (email === undefined || token === undefined) {
    return (
      <main>
        <div className="card">
          <p className="brand">Nova Reception</p>
          <h1>That link is incomplete</h1>
          <p className="lede">Open the reset link from your email, or ask for a new one.</p>
          <Link className="button button--secondary" href="/forgot-password">
            Request a new link
          </Link>
        </div>
      </main>
    )
  }

  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>Choose a new password</h1>
        <p className="lede">
          Setting it signs you out everywhere else — on every device, including any you did not
          recognise.
        </p>

        {error !== undefined && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}

        <form action={resetPasswordAction} noValidate>
          <input type="hidden" name="email" value={email} />
          <input type="hidden" name="token" value={token} />

          <div className="field">
            <label htmlFor="password">New password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              aria-describedby="password-hint"
            />
            <span className="hint" id="password-hint">
              At least 10 characters.
            </span>
          </div>

          <button type="submit">Set new password</button>
        </form>

        <p className="footnote">
          <Link href="/login">Back to sign in</Link>
        </p>
      </div>
    </main>
  )
}
