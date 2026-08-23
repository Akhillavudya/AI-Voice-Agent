import Link from 'next/link'
import { resendVerificationAction, verifyEmailAction } from '../actions'
import { errorMessage, one } from '../messages'

export const runtime = 'nodejs'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * Two states in one route:
 *
 *   /verify?sent=1              "we emailed you a link"
 *   /verify?email=…&token=…     the link itself
 *
 * The link does not verify on GET. A prefetching mail client or link scanner would
 * consume a single-use token before the person ever clicked it, so the page shows a
 * button and the state change happens on POST.
 */
export default async function VerifyPage({ searchParams }: PageProps) {
  const params = await searchParams
  const error = errorMessage(one(params['error']))
  const email = one(params['email'])
  const token = one(params['token'])
  const sent = one(params['sent']) === '1'
  const hasLink = email !== undefined && token !== undefined

  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>{hasLink ? 'Confirm your email' : 'Check your inbox'}</h1>

        {error !== undefined && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}

        {hasLink ? (
          <>
            <p className="lede">
              Confirm that <strong>{email}</strong> is your address.
            </p>
            <form action={verifyEmailAction}>
              <input type="hidden" name="email" value={email} />
              <input type="hidden" name="token" value={token} />
              <button type="submit">Confirm my email</button>
            </form>
          </>
        ) : (
          <>
            <p className="lede">
              {sent
                ? 'If that address needs confirming, a link is on its way. It expires in 24 hours.'
                : 'Open the link we emailed you to finish setting up your account.'}
            </p>
            <p className="hint">
              Running locally with <code>PROVIDER_MODE=mock</code>? The link is printed in the
              terminal running <code>pnpm dev</code>.
            </p>
            <form action={resendVerificationAction} noValidate>
              <div className="field">
                <label htmlFor="email">Email address</label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  inputMode="email"
                  defaultValue={email ?? ''}
                  required
                />
              </div>
              <button className="button--secondary" type="submit">
                Send the link again
              </button>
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
