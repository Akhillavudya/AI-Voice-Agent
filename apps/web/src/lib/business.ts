/**
 * The dashboard's entry gate. Every `/app/[businessSlug]/*` page and every server
 * action starts here and nowhere else.
 *
 * Three checks, in this order, and all three must agree:
 *   1. there is a session
 *   2. the session's own membership list contains this slug
 *   3. the middleware's `x-nova-business-id` header matches that membership
 *
 * Any disagreement is `notFound()`, never `forbidden` — a 403 confirms the slug
 * exists, which turns the URL bar into a tenant directory one guess at a time
 * (ARCHITECTURE.md 4.1). The header alone is not trusted: middleware strips inbound
 * copies, but the session list is the authority and the header is only the fast path.
 *
 * Everything past this point reads through `withTenant(businessId, …)`, so RLS is the
 * second layer under a check that has already passed.
 */

import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { withTenant, type MembershipRole } from '@nova/db'
import { auth } from '@/auth'
import type { SessionMembership } from '@/auth/memberships'
import { BUSINESS_ID_HEADER } from '@/middleware'

export interface BusinessContext {
  readonly businessId: string
  readonly slug: string
  readonly name: string
  readonly role: MembershipRole
  readonly timeZone: string
  readonly currency: string
  readonly industry: string
  readonly status: string
  readonly recordingEnabled: boolean
  readonly phonePublic: string | null
  readonly userId: string
  readonly userEmail: string
  readonly userName: string | null
  readonly memberships: readonly SessionMembership[]
  /** Branding from the owning agency, if there is one. Drives the white label. */
  readonly agency: { readonly name: string; readonly slug: string; readonly accent: string } | null
}

const AGENCY_BRANDING_KEYS = ['accent'] as const

function accentFrom(branding: unknown): string {
  if (typeof branding !== 'object' || branding === null) return ''
  const record = branding as Record<string, unknown>
  for (const key of AGENCY_BRANDING_KEYS) {
    const value = record[key]
    // Hex only. Branding is tenant-supplied and it lands in a `style` attribute, so
    // anything that is not six hex digits is dropped rather than sanitised.
    if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value
  }
  return ''
}

/**
 * The same three checks, returning `null` instead of rendering.
 *
 * Route handlers need this: `notFound()` and `redirect()` are page-rendering controls,
 * and an API that throws one of them answers a fetch with an HTML error page. It is
 * also worth noting that `/api/*` is outside the middleware matcher, so there is no
 * `x-nova-business-id` header on these requests at all — the session's membership list
 * is the only authority, which is exactly how it should be.
 */
export async function resolveBusiness(slug: string): Promise<BusinessContext | null> {
  const session = await auth()
  if (session === null) return null

  const membership = session.memberships.find((m) => m.businessSlug === slug)
  if (membership === undefined) return null

  const headerBusinessId = (await headers()).get(BUSINESS_ID_HEADER)
  if (headerBusinessId !== null && headerBusinessId !== membership.businessId) return null

  const business = await withTenant(membership.businessId, async (tx) =>
    tx.business.findUnique({
      where: { id: membership.businessId },
      select: {
        id: true,
        slug: true,
        name: true,
        timezone: true,
        currency: true,
        industry: true,
        status: true,
        recordingEnabled: true,
        phonePublic: true,
        agency: { select: { name: true, slug: true, branding: true } },
      },
    }),
  )

  if (business === null) return null

  return {
    businessId: business.id,
    slug: business.slug,
    name: business.name,
    role: membership.role,
    timeZone: business.timezone,
    currency: business.currency,
    industry: business.industry,
    status: business.status,
    recordingEnabled: business.recordingEnabled,
    phonePublic: business.phonePublic,
    userId: session.user.id,
    userEmail: session.user.email ?? '',
    userName: session.user.name ?? null,
    memberships: session.memberships,
    agency:
      business.agency === null
        ? null
        : {
            name: business.agency.name,
            slug: business.agency.slug,
            accent: accentFrom(business.agency.branding),
          },
  }
}

/**
 * Resolves the slug in the URL to a business the caller may actually see, or 404s.
 * Every page and every server action starts here.
 */
export async function requireBusiness(slug: string): Promise<BusinessContext> {
  const session = await auth()
  if (session === null) redirect(`/login?redirectTo=/app/${encodeURIComponent(slug)}`)

  const context = await resolveBusiness(slug)
  if (context === null) notFound()
  return context
}

/* --------------------------------------------------------------------- roles */

/** Who may change configuration, billing, staff and compliance. */
export const MANAGE_ROLES: readonly MembershipRole[] = ['owner', 'manager', 'agency_admin']

export function canManage(role: MembershipRole): boolean {
  return MANAGE_ROLES.includes(role)
}

/** Billing and compliance are the owner's call, not a manager's. */
export function canOwn(role: MembershipRole): boolean {
  return role === 'owner' || role === 'agency_admin'
}

/**
 * The action-side guard. A `staff` role that posts a delete straight to the endpoint
 * gets the same 404 as a stranger: the row is not theirs to see, so it does not exist.
 */
export function assertManage(context: BusinessContext): void {
  if (!canManage(context.role)) notFound()
}

export function assertOwn(context: BusinessContext): void {
  if (!canOwn(context.role)) notFound()
}

/* ------------------------------------------------------------------ actions */

/** The shape every server action returns to a `useActionState` form. */
export type ActionResult =
  | { readonly ok: true; readonly message?: string }
  | { readonly ok: false; readonly message: string; readonly field?: string }

export function actionOk(message?: string): ActionResult {
  return message === undefined ? { ok: true } : { ok: true, message }
}

export function actionError(message: string, field?: string): ActionResult {
  return field === undefined ? { ok: false, message } : { ok: false, message, field }
}
