/**
 * Where to send someone after an auth action, and how not to send them somewhere else.
 */

import type { SessionMembership } from './memberships'

/**
 * Accepts only a same-site absolute path.
 *
 * `//evil.example` is a valid protocol-relative URL that browsers follow off-site, and
 * it survives a naive `startsWith('/')` check — which is exactly how open redirects get
 * shipped. Anything that is not a single leading slash falls back.
 */
export function safeRedirect(target: string | undefined | null, fallback = '/app'): string {
  if (typeof target !== 'string' || target.length === 0) return fallback
  if (!target.startsWith('/')) return fallback
  if (target.startsWith('//')) return fallback
  if (target.startsWith('/\\')) return fallback
  return target
}

/** One business goes straight in; none or several land on the picker. */
export function landingPath(memberships: readonly SessionMembership[]): string {
  const only = memberships.length === 1 ? memberships[0] : undefined
  return only === undefined ? '/app' : `/app/${only.businessSlug}`
}
