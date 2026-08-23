/**
 * A route whose only job is to be a 404.
 *
 * Middleware cannot render; it can only redirect or rewrite. Rewriting a failed
 * membership check to this route makes Next render `not-found.tsx` with a real HTTP 404
 * while the address bar still shows the URL the user typed. The alternative — rewriting
 * to a made-up path and hoping Next 404s it — depends on framework internals.
 */

import { notFound } from 'next/navigation'

export default function NotFoundRoute(): never {
  notFound()
}
