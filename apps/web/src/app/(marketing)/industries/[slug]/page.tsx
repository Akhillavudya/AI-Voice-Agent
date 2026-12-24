/**
 * One page per industry, generated from `lib/industries.ts` — the same table that
 * prefills onboarding. That is the whole point: the page promises "your services are
 * already there" and the promise is kept by the identical constant.
 */

import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { INDUSTRIES, findIndustry } from '@/lib/industries'
import { money, minutes, spokenTimeOfDay, WEEKDAY_NAMES } from '@/lib/format'

interface PageProps {
  params: Promise<{ slug: string }>
}

export function generateStaticParams(): { slug: string }[] {
  return INDUSTRIES.map((industry) => ({ slug: industry.slug }))
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const industry = findIndustry(slug)
  if (industry === undefined) return { title: 'Industry not found' }
  return {
    title: `AI receptionist for a ${industry.name.toLowerCase()}`,
    description: industry.sub,
  }
}

export default async function IndustryPage({ params }: PageProps) {
  const { slug } = await params
  const industry = findIndustry(slug)
  if (industry === undefined) notFound()

  // Collapse the split-shift rows into one line per weekday.
  const byWeekday = new Map<number, string[]>()
  for (const row of industry.hours) {
    const list = byWeekday.get(row.weekday) ?? []
    list.push(`${spokenTimeOfDay(row.opensAt)} – ${spokenTimeOfDay(row.closesAt)}`)
    byWeekday.set(row.weekday, list)
  }

  return (
    <>
      <section className="nv-section" style={{ borderTop: 0 }}>
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">{industry.name}</p>
            <h2>{industry.headline}</h2>
            <p>{industry.sub}</p>
          </div>

          <div className="nv-inline">
            <Link className="nv-btn nv-btn--primary nv-btn--lg" href={`/signup?industry=${industry.slug}`}>
              Start free with {industry.name.toLowerCase()} defaults
            </Link>
            <Link className="nv-btn nv-btn--lg" href="/pricing">
              See pricing
            </Link>
          </div>
        </div>
      </section>

      {industry.painPoints.length === 0 ? null : (
        <section className="nv-section">
          <div className="nv-shell">
            <div className="nv-section__head">
              <h2>Why the phone goes unanswered here</h2>
            </div>
            <div className="nv-features">
              {industry.painPoints.map((point) => (
                <article className="nv-feature" key={point}>
                  <p style={{ color: 'var(--ink)' }}>{point}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {industry.sampleTurns.length === 0 ? null : (
        <section className="nv-section">
          <div className="nv-shell">
            <div className="nv-section__head">
              <p className="nv-eyebrow">A real exchange</p>
              <h2>What your callers ask, and what Nova says back</h2>
            </div>

            <div className="nv-call" style={{ maxWidth: '46rem' }}>
              <div className="nv-call__body" style={{ minHeight: 0, maxHeight: 'none', justifyContent: 'flex-start' }}>
                {industry.sampleTurns.map((turn, i) => (
                  <div className={`nv-line nv-line--${turn.who}`} key={i}>
                    <span className="nv-line__at">{`0:${String(i * 6).padStart(2, '0')}`}</span>
                    <span>
                      <span className="nv-line__who">{turn.who === 'agent' ? 'Nova' : 'Caller'}</span>
                      <span className="nv-line__text">{turn.text}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">Prefilled on day one</p>
            <h2>These are already in your account before you type anything</h2>
            <p>
              Edit the prices, rename the services, delete what you do not offer. Nothing
              here is fixed — it is a starting point so that setup is ten minutes and not
              an evening.
            </p>
          </div>

          <div className="nv-cols nv-cols--32">
            <div className="nv-card">
              <div className="nv-card__head">
                <h3 className="nv-card__title">Services</h3>
              </div>
              <div className="nv-tablewrap">
                <table className="nv-table">
                  <thead>
                    <tr>
                      <th scope="col">Service</th>
                      <th scope="col" className="nv-table__num">
                        Duration
                      </th>
                      <th scope="col" className="nv-table__num">
                        Price
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {industry.services.map((service) => (
                      <tr key={service.name}>
                        <td>{service.name}</td>
                        <td className="nv-table__num">{minutes(service.durationMin)}</td>
                        <td className="nv-table__num">
                          {service.priceMinor === 0 ? 'Free' : money(service.priceMinor)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="nv-card">
              <div className="nv-card__head">
                <h3 className="nv-card__title">Opening hours</h3>
              </div>
              <div className="nv-tablewrap">
                <table className="nv-table">
                  <thead>
                    <tr>
                      <th scope="col">Day</th>
                      <th scope="col">Hours</th>
                    </tr>
                  </thead>
                  <tbody>
                    {WEEKDAY_NAMES.map((name, weekday) => (
                      <tr key={name}>
                        <td>{name}</td>
                        <td>{(byWeekday.get(weekday) ?? ['Closed']).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {industry.faqs.length === 0 ? null : (
            <div style={{ marginTop: 'var(--sp-6)' }}>
              <h3 style={{ marginBottom: 'var(--sp-3)' }}>Answers Nova starts with</h3>
              <div className="nv-faq">
                {industry.faqs.map((faq) => (
                  <details key={faq.question}>
                    <summary>{faq.question}</summary>
                    <p>{faq.answer}</p>
                  </details>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-cta">
            <h2>Set it up in the time between two customers</h2>
            <p>{industry.missedCallCost} Fourteen days free, no card.</p>
            <Link className="nv-btn nv-btn--primary nv-btn--lg" href={`/signup?industry=${industry.slug}`}>
              Start free
            </Link>
          </div>
        </div>
      </section>
    </>
  )
}
