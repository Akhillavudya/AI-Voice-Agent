/**
 * The dark landing. `theme-dark` swaps the token values; `marketing` scopes the
 * landing's own rules so nothing here can reach the dashboard.
 */

import type { ReactNode } from 'react'
import { MarketingFooter, MarketingNav } from '@/components/marketing/chrome'

export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div className="theme-dark marketing">
      <a className="nv-skip" href="#main">
        Skip to content
      </a>
      <MarketingNav />
      <main id="main">{children}</main>
      <MarketingFooter />
    </div>
  )
}
