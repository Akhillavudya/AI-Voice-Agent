/**
 * The dashboard frame: sidebar, topbar, business switcher.
 *
 * The sidebar is a `<nav>` on desktop and a horizontally scrolling tab strip under
 * 900px — not a hamburger. A salon owner checking between clients taps twice at most,
 * and a menu that has to be opened before it can be read costs one of those taps.
 *
 * `aria-current="page"` is set from the pathname, which is why this is a client
 * component. It renders no state of its own and fetches nothing.
 */

'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Glyph, type GlyphName } from '@nova/ui'

export interface NavItem {
  readonly href: string
  readonly label: string
  readonly icon: GlyphName
  readonly count?: number
  /**
   * Highlight only on an exact path match. Set on the overview (whose href is a prefix
   * of every other page) and on Settings (whose child is a nav item of its own).
   */
  readonly exact?: boolean
}

export interface NavGroup {
  readonly label: string
  readonly items: readonly NavItem[]
}

export function navGroups(slug: string, newLeads: number): readonly NavGroup[] {
  const base = `/app/${slug}`
  return [
    {
      label: 'Today',
      items: [
        { href: base, label: 'Overview', icon: 'grid', exact: true },
        { href: `${base}/calls`, label: 'Calls', icon: 'phone' },
        { href: `${base}/appointments`, label: 'Appointments', icon: 'calendar' },
      ],
    },
    {
      label: 'People',
      items: [
        { href: `${base}/customers`, label: 'Customers', icon: 'users' },
        ...(newLeads > 0
          ? [{ href: `${base}/leads`, label: 'Leads', icon: 'spark' as const, count: newLeads }]
          : [{ href: `${base}/leads`, label: 'Leads', icon: 'spark' as const }]),
      ],
    },
    {
      label: 'Your business',
      items: [
        { href: `${base}/services`, label: 'Services', icon: 'tag' },
        { href: `${base}/staff`, label: 'Staff', icon: 'users' },
        { href: `${base}/knowledge`, label: 'Knowledge', icon: 'book' },
      ],
    },
    {
      label: 'The receptionist',
      items: [
        { href: `${base}/receptionist`, label: 'Receptionist', icon: 'bot' },
        { href: `${base}/phone`, label: 'Phone number', icon: 'phone' },
        { href: `${base}/analytics`, label: 'Analytics', icon: 'chart' },
      ],
    },
    {
      label: 'Account',
      items: [
        { href: `${base}/billing`, label: 'Billing', icon: 'card' },
        { href: `${base}/settings`, label: 'Settings', icon: 'gear', exact: true },
        { href: `${base}/settings/compliance`, label: 'Compliance', icon: 'shield' },
      ],
    },
  ]
}

export function Sidebar({
  groups,
  footer,
}: {
  groups: readonly NavGroup[]
  footer?: ReactNode
}) {
  const pathname = usePathname()

  return (
    <nav className="nv-side" aria-label="Dashboard">
      {groups.map((group) => (
        <div className="nv-side__group" key={group.label}>
          <p className="nv-side__label">{group.label}</p>
          {group.items.map((item) => {
            // Prefix match by default, so a call detail page still highlights "Calls".
            const active =
              item.exact === true
                ? pathname === item.href
                : pathname === item.href || pathname.startsWith(`${item.href}/`)
            return (
              <Link
                className="nv-side__link"
                href={item.href}
                key={item.href}
                {...(active ? { 'aria-current': 'page' as const } : {})}
              >
                <Glyph name={item.icon} />
                {item.label}
                {item.count === undefined ? null : (
                  <span className="nv-side__count">{item.count}</span>
                )}
              </Link>
            )
          })}
        </div>
      ))}
      {footer === undefined ? null : <div className="nv-side__foot">{footer}</div>}
    </nav>
  )
}

export interface SwitcherBusiness {
  readonly slug: string
  readonly name: string
  readonly role: string
}

/**
 * The business switcher. A `<details>` rather than a popover library: it opens with
 * one tap, closes on Escape, and needs no JavaScript to do either.
 */
export function BusinessSwitcher({
  current,
  businesses,
  agencyHref,
}: {
  current: SwitcherBusiness
  businesses: readonly SwitcherBusiness[]
  agencyHref?: string
}) {
  if (businesses.length <= 1 && agencyHref === undefined) {
    return <span style={{ fontWeight: 600 }}>{current.name}</span>
  }

  return (
    <details className="nv-switcher">
      <summary aria-label={`Current business: ${current.name}. Switch business`}>
        {current.name}
        <Glyph name="arrow" size={13} />
      </summary>
      <div className="nv-switcher__menu">
        {businesses.map((business) => (
          <Link href={`/app/${business.slug}`} key={business.slug}>
            {business.name}
            <small>{business.role.replace('_', ' ')}</small>
          </Link>
        ))}
        {agencyHref === undefined ? null : (
          <Link href={agencyHref}>
            All businesses
            <small>Agency overview</small>
          </Link>
        )}
      </div>
    </details>
  )
}
