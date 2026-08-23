import Link from 'next/link'
import { signUpAction } from '../actions'
import { errorMessage, one } from '../messages'

export const runtime = 'nodejs'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function SignUpPage({ searchParams }: PageProps) {
  const params = await searchParams
  const error = errorMessage(one(params['error']))

  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>Create your account</h1>
        <p className="lede">You will confirm your email address in the next step.</p>

        {error !== undefined && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}

        <form action={signUpAction} noValidate>
          <div className="field">
            <label htmlFor="name">Your name</label>
            <input id="name" name="name" type="text" autoComplete="name" required />
          </div>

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
              autoComplete="new-password"
              minLength={10}
              required
              aria-describedby="password-hint"
            />
            <span className="hint" id="password-hint">
              At least 10 characters. Length beats punctuation.
            </span>
          </div>

          <button type="submit">Create account</button>
        </form>

        <p className="footnote">
          Already have an account? <Link href="/login">Sign in</Link>
        </p>
      </div>
    </main>
  )
}
