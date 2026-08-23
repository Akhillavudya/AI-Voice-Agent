/**
 * Placeholder home page. The marketing site is Phase 8; this exists so the app has a
 * root and so the auth pages have somewhere to link back to.
 */

import Link from 'next/link'

export default function HomePage() {
  return (
    <main>
      <div className="card">
        <p className="brand">Nova Reception</p>
        <h1>An AI receptionist that never misses a call</h1>
        <p className="lede">The marketing site lands in a later phase. Sign in to continue.</p>
        <Link className="button" href="/login">
          Sign in
        </Link>
        <p className="footnote">
          New here? <Link href="/signup">Create an account</Link>
        </p>
      </div>
    </main>
  )
}
