/**
 * The landing's frame: the mark, the nav, and the footer. Server components — a
 * navigation bar that ships a hydration bundle to hold three links is a page that
 * loads slower for no reason.
 *
 * The mark is four bars at rest. It is the product's own waveform frozen, which is
 * both cheaper than a logo file and more honest than one.
 */

import Link from 'next/link'
import { INDUSTRIES } from '@/lib/industries'

export function Brand({ href = '/' }: { href?: string }) {
  return (
    <Link className="nv-brand" href={href}>
      <span className="nv-brand__mark" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      Nova Reception
    </Link>
  )
}

export function MarketingNav() {
  return (
    <header className="nv-nav">
      <div className="nv-shell nv-nav__inner">
        <Brand />
        <nav className="nv-nav__links" aria-label="Main">
          <Link href="/how-it-works">How it works</Link>
          <Link href="/industries" data-secondary>
            Industries
          </Link>
          <Link href="/pricing">Pricing</Link>
          <Link href="/demo" data-secondary>
            Demo
          </Link>
          <Link href="/login" data-secondary>
            Sign in
          </Link>
          <Link className="nv-btn nv-btn--primary nv-btn--sm" href="/signup">
            Start free
          </Link>
        </nav>
      </div>
    </header>
  )
}

export function MarketingFooter() {
  return (
    <footer className="nv-footer">
      <div className="nv-shell">
        <div className="nv-footer__grid">
          <div>
            <Brand />
            <p style={{ marginTop: 'var(--sp-3)', maxWidth: '32ch' }}>
              An AI receptionist for Indian small businesses. Inbound calls, real
              bookings, no missed customers.
            </p>
          </div>

          <div>
            <h3>Product</h3>
            <ul>
              <li>
                <Link href="/how-it-works">How it works</Link>
              </li>
              <li>
                <Link href="/pricing">Pricing</Link>
              </li>
              <li>
                <Link href="/demo">Try a call</Link>
              </li>
            </ul>
          </div>

          <div>
            <h3>Industries</h3>
            <ul>
              {INDUSTRIES.slice(0, 5).map((industry) => (
                <li key={industry.slug}>
                  <Link href={`/industries/${industry.slug}`}>{industry.name}</Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3>Company</h3>
            <ul>
              <li>
                <Link href="/legal/privacy">Privacy</Link>
              </li>
              <li>
                <Link href="/legal/terms">Terms</Link>
              </li>
              <li>
                <Link href="/legal/dpa">Data processing</Link>
              </li>
              <li>
                <Link href="/legal/compliance">DPDP &amp; TRAI</Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="nv-footer__legal">
          <span>© {new Date().getFullYear()} Nova Reception</span>
          <span>Made in India for Indian businesses</span>
          <span>Inbound calls only — no outbound marketing dialling</span>
        </div>
      </div>
    </footer>
  )
}
