/**
 * The memberships a session carries, and the slug → membership resolution the
 * dashboard middleware runs on every request.
 *
 * These are the only queries in the app that legitimately cross tenants, which is why
 * they run inside `withUser` rather than `withTenant`: the question "which businesses
 * is this person in?" cannot be asked from inside one business. `withUser` sets
 * `app.user_id`, and the identity RLS policies allow a SELECT on `memberships` and
 * `businesses` restricted to that user's own rows — nothing else is reachable.
 */

import { withUser } from '@nova/db'
import type { MembershipRole } from '@nova/db'

export interface SessionMembership {
  readonly businessId: string
  readonly businessSlug: string
  readonly businessName: string
  readonly role: MembershipRole
}

/** Every membership the user holds, ordered so the default landing choice is stable. */
export async function loadMemberships(userId: string): Promise<SessionMembership[]> {
  const rows = await withUser(userId, async (tx) =>
    tx.membership.findMany({
      where: { userId },
      select: {
        role: true,
        business: { select: { id: true, slug: true, name: true } },
      },
      orderBy: { business: { name: 'asc' } },
    }),
  )

  return rows.map((row) => ({
    businessId: row.business.id,
    businessSlug: row.business.slug,
    businessName: row.business.name,
    role: row.role,
  }))
}

/**
 * Resolves a URL slug to the caller's membership, or undefined.
 *
 * Undefined means the same thing for "no such business" and "a business you are not a
 * member of", and the caller must render 404 for both. A 403 would confirm that the
 * slug exists, which is a tenant list leaked one guess at a time.
 */
export async function resolveMembership(
  userId: string,
  businessSlug: string,
): Promise<SessionMembership | undefined> {
  const rows = await withUser(userId, async (tx) =>
    tx.membership.findMany({
      where: { userId, business: { slug: businessSlug } },
      select: {
        role: true,
        business: { select: { id: true, slug: true, name: true } },
      },
      take: 1,
    }),
  )

  const row = rows[0]
  if (row === undefined) return undefined

  return {
    businessId: row.business.id,
    businessSlug: row.business.slug,
    businessName: row.business.name,
    role: row.role,
  }
}
