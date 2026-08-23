/**
 * The business picker. Everything past this point is Phase 5 — this page exists so that
 * sign-in has somewhere to land and so the middleware has something to protect.
 */

import Link from 'next/link'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { signOutAction } from '../(auth)/actions'

export const runtime = 'nodejs'

export default async function AppIndexPage() {
  const session = await auth()
  if (session === null) redirect('/login?redirectTo=/app')

  const memberships = session.memberships

  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>Choose a business</h1>
        <p className="lede">Signed in as {session.user.email}.</p>

        {memberships.length === 0 ? (
          <p className="alert alert--ok" role="status">
            Your account is not attached to a business yet. Onboarding arrives in a later phase.
          </p>
        ) : (
          <ul>
            {memberships.map((membership) => (
              <li key={membership.businessId}>
                <Link href={`/app/${membership.businessSlug}`}>{membership.businessName}</Link>{' '}
                <span className="hint">{membership.role}</span>
              </li>
            ))}
          </ul>
        )}

        <form action={signOutAction}>
          <button className="button--secondary" type="submit">
            Sign out
          </button>
        </form>
      </div>
    </main>
  )
}
