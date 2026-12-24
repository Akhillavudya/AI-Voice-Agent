/**
 * The dashboard shell. Reaching this layout is already an assertion: the middleware
 * proved the signed-in user holds a membership for this slug, and `requireBusiness`
 * proves it a second time from the session rather than from a header.
 *
 * Everything below it runs dynamically. These pages read `headers()` and query
 * per-tenant data, so there is nothing here that could be prerendered even if we
 * wanted it to be.
 */

import type { CSSProperties, ReactNode } from 'react'
import Link from 'next/link'
import { withTenant } from '@nova/db'
import { requireBusiness } from '@/lib/business'
import { BusinessSwitcher, Sidebar, navGroups } from '@/components/app/shell'
import { signOutAction } from '@/app/(auth)/actions'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface LayoutProps {
  children: ReactNode
  params: Promise<{ businessSlug: string }>
}

export default async function BusinessLayout({ children, params }: LayoutProps) {
  const { businessSlug } = await params
  const context = await requireBusiness(businessSlug)

  const newLeads = await withTenant(context.businessId, async (tx) =>
    tx.lead.count({ where: { status: 'new', erasedAt: null } }),
  )

  const groups = navGroups(context.slug, newLeads)
  const businesses = context.memberships.map((m) => ({
    slug: m.businessSlug,
    name: m.businessName,
    role: m.role,
  }))

  return (
    <div
      className="theme-light app"
      // Light white-label: an agency's accent replaces the fill everywhere a primary
      // button, a chart's first series and the active nav item read it. Validated as
      // six hex digits in `requireBusiness` before it ever reaches this attribute.
      style={
        context.agency?.accent !== undefined && context.agency.accent.length > 0
          ? ({ '--accent-fill': context.agency.accent } as CSSProperties)
          : undefined
      }
    >
      <a className="nv-skip" href="#content">
        Skip to content
      </a>

      <Sidebar
        groups={groups}
        footer={
          <>
            <span>{context.userEmail}</span>
            <form action={signOutAction}>
              <button className="nv-btn nv-btn--ghost nv-btn--sm" type="submit">
                Sign out
              </button>
            </form>
          </>
        }
      />

      <div className="nv-main">
        <header className="nv-top">
          <BusinessSwitcher
            current={{ slug: context.slug, name: context.name, role: context.role }}
            businesses={businesses}
            {...(context.agency === null && businesses.length < 2 ? {} : { agencyHref: '/agency' })}
          />
          {context.status === 'onboarding' ? (
            <Link className="nv-badge nv-badge--warn" href="/onboarding/1">
              Setup unfinished — finish it
            </Link>
          ) : null}
          <div className="nv-top__right">
            <Link className="nv-btn nv-btn--sm" href={`/app/${context.slug}/receptionist`}>
              Test the receptionist
            </Link>
          </div>
        </header>

        <div id="content">{children}</div>
      </div>
    </div>
  )
}
