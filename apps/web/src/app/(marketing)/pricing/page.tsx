/**
 * Pricing. Built from `lib/plans.ts`, which is built from MASTER-PLAN section 10's
 * unit economics — so the page cannot drift from what billing actually charges.
 *
 * The cost-per-minute honesty is deliberate. Owners in this market have been sold
 * "unlimited" plans that throttle, and showing the overage rate next to the included
 * bundle is what makes the bundle believable.
 */

import type { Metadata } from 'next'
import Link from 'next/link'
import { Glyph } from '@nova/ui'
import { PLANS, TRIAL_DAYS, TRIAL_MINUTES } from '@/lib/plans'
import { money } from '@/lib/format'

export const metadata: Metadata = {
  title: 'Pricing',
  description:
    'Three plans from ₹2,499 a month, billed by talk minute. Overage at ₹6 a minute, spend caps included, no card for the 14-day trial.',
}

const COMPARE = [
  { label: 'Talk minutes included', values: ['300', '900', '2,500'] },
  { label: 'Overage per minute', values: ['₹6', '₹6', '₹6'] },
  { label: 'Phone numbers', values: ['1', '1', 'Up to 5'] },
  { label: 'Services and staff', values: ['Unlimited', 'Unlimited', 'Unlimited'] },
  { label: 'Bookings, reschedules, cancellations', values: ['Yes', 'Yes', 'Yes'] },
  { label: 'Lead capture and transfer', values: ['Yes', 'Yes', 'Yes'] },
  { label: 'Transcripts and call summaries', values: ['Yes', 'Yes', 'Yes'] },
  { label: 'Knowledge base', values: ['10 entries', 'Unlimited', 'Unlimited'] },
  { label: 'Analytics', values: ['Last 30 days', 'Full history', 'Full history'] },
  { label: 'Email notifications', values: ['Bookings only', 'All alerts + digest', 'All alerts + digest'] },
  { label: 'Multiple businesses', values: ['—', '—', 'Yes'] },
  { label: 'Agency dashboard and branding', values: ['—', '—', 'Yes'] },
  { label: 'Call recording (opt-in)', values: ['Yes', 'Yes', 'Yes'] },
  { label: 'Data export and erasure', values: ['Yes', 'Yes', 'Yes'] },
] as const

const FAQS = [
  {
    q: 'What counts as a talk minute?',
    a: 'The seconds a caller is connected to Nova, rounded up to the minute at the end of each call. Ringing does not count. A call that transfers to you stops counting the moment it transfers.',
  },
  {
    q: 'What happens when I run out of minutes?',
    a: 'Nothing breaks. Extra minutes bill at ₹6 each and appear on the next invoice. You can also set a daily cap so a bad day cannot become a bad bill.',
  },
  {
    q: 'Is there a setup fee?',
    a: 'No. If you want a new +91 number rather than forwarding your existing one, the number rental is passed through at cost and shown before you confirm.',
  },
  {
    q: 'Can I cancel?',
    a: 'Any time, from the billing page. You keep the rest of the month you paid for, and you can export your customers, appointments and transcripts on the way out.',
  },
] as const

export default function PricingPage() {
  return (
    <>
      <section className="nv-section" style={{ borderTop: 0 }}>
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">Pricing</p>
            <h2>Pay for the minutes your customers spend talking</h2>
            <p>
              Not per call, not per user, not per &ldquo;credit&rdquo;. Every plan starts
              with {TRIAL_DAYS} days and {TRIAL_MINUTES} free minutes, and there is no card
              until you point a real number at it.
            </p>
          </div>

          <div className="nv-plans">
            {PLANS.map((plan) => (
              <article
                className={`nv-plan${plan.featured === true ? ' nv-plan--featured' : ''}`}
                key={plan.id}
              >
                <div>
                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-3)' }}
                  >
                    <h3>{plan.name}</h3>
                    {plan.featured === true ? (
                      <span className="nv-badge nv-badge--warn">Most chosen</span>
                    ) : null}
                  </div>
                  <p className="nv-small nv-muted" style={{ marginTop: 4 }}>
                    {plan.bestFor}
                  </p>
                </div>

                <p className="nv-plan__price">
                  {money(plan.priceMinor)} <small>/month</small>
                </p>

                <Link
                  className={`nv-btn nv-btn--block ${plan.featured === true ? 'nv-btn--primary' : ''}`}
                  href={`/signup?plan=${plan.id}`}
                >
                  Start with {plan.name}
                </Link>

                <ul className="nv-plan__list">
                  {plan.features.map((feature) => (
                    <li key={feature}>
                      <Glyph name="check" size={14} />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <h2>Everything side by side</h2>
          </div>

          <div className="nv-tablewrap nv-card">
            <table className="nv-table">
              <caption className="nv-visually-hidden">Plan comparison</caption>
              <thead>
                <tr>
                  <th scope="col">Feature</th>
                  {PLANS.map((plan) => (
                    <th scope="col" key={plan.id} style={{ textAlign: 'center' }}>
                      {plan.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {COMPARE.map((row) => (
                  <tr key={row.label}>
                    <th scope="row" style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0, fontSize: 'var(--t-body)' }}>
                      {row.label}
                    </th>
                    {row.values.map((value, i) => (
                      <td key={i} style={{ textAlign: 'center' }}>
                        {value}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <h2>What it actually costs us to answer your phone</h2>
            <p>
              We would rather show you than be asked. A well-tuned minute costs us between
              ₹2.50 and ₹5.50 in telephony, speech and model time. That is why minutes are
              the unit, why long rambling calls are worth ending politely, and why every
              account has a spend cap you control.
            </p>
          </div>

          <div className="nv-faq">
            {FAQS.map((faq) => (
              <details key={faq.q}>
                <summary>{faq.q}</summary>
                <p>{faq.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-cta">
            <h2>Try it before you pay for it</h2>
            <p>
              {TRIAL_DAYS} days, {TRIAL_MINUTES} minutes, no card. Test it by typing at the
              agent in your dashboard before a single customer hears it.
            </p>
            <Link className="nv-btn nv-btn--primary nv-btn--lg" href="/signup">
              Start free
            </Link>
          </div>
        </div>
      </section>
    </>
  )
}
