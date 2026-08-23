/**
 * Dashboard placeholder. Reaching this page at all is the assertion: middleware has
 * already proved the signed-in user holds a membership for this slug, or rewritten the
 * request to a 404.
 *
 * The real dashboard is Phase 5.
 */

import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { auth } from '@/auth'
import { BUSINESS_ID_HEADER } from '@/middleware'
import { signOutAction } from '../../(auth)/actions'

export const runtime = 'nodejs'

interface PageProps {
  params: Promise<{ businessSlug: string }>
}

export default async function BusinessDashboardPage({ params }: PageProps) {
  const { businessSlug } = await params
  const session = await auth()
  if (session === null) notFound()

  // Defence in depth: the middleware header is the fast path, the session's own
  // membership list is the check. If they ever disagree, the answer is 404.
  const businessId = (await headers()).get(BUSINESS_ID_HEADER)
  const membership = session.memberships.find((m) => m.businessSlug === businessSlug)
  if (membership === undefined || membership.businessId !== businessId) notFound()

  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>{membership.businessName}</h1>
        <p className="lede">
          You are signed in as <strong>{membership.role}</strong>. The dashboard itself arrives in
          Phase 5.
        </p>
        <form action={signOutAction}>
          <button className="button--secondary" type="submit">
            Sign out
          </button>
        </form>
      </div>
    </main>
  )
}
