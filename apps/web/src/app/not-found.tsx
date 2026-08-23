/**
 * The 404 page. Also what the dashboard middleware renders when a business slug does
 * not resolve to one of your memberships — deliberately indistinguishable from a slug
 * that does not exist.
 */

import Link from 'next/link'

export default function NotFound() {
  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>Not found</h1>
        <p className="lede">That page does not exist, or you do not have access to it.</p>
        <Link className="button button--secondary" href="/app">
          Back to your dashboard
        </Link>
      </div>
    </main>
  )
}
