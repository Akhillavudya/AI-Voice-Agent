import type { Metadata } from 'next'
import Link from 'next/link'
import { INDUSTRIES } from '@/lib/industries'

export const metadata: Metadata = {
  title: 'Industries',
  description:
    'Salons, dental clinics, gyms, polyclinics, workshops, coaching centres and vets — each with services, prices and hours already filled in.',
}

export default function IndustriesPage() {
  return (
    <section className="nv-section" style={{ borderTop: 0 }}>
      <div className="nv-shell">
        <div className="nv-section__head">
          <p className="nv-eyebrow">Industries</p>
          <h2>Pick what you do. Nova starts with your trade already configured.</h2>
          <p>
            Each of these arrives with a service list, a price list, an opening-hours
            pattern and the questions your callers actually ask. You correct what is wrong
            instead of typing forty fields.
          </p>
        </div>

        <div className="nv-industries">
          {INDUSTRIES.map((industry) => (
            <Link className="nv-industry" href={`/industries/${industry.slug}`} key={industry.slug}>
              <strong>{industry.name}</strong>
              <span>{industry.services.length} services prefilled</span>
              <span>{industry.missedCallCost}</span>
            </Link>
          ))}
        </div>
      </div>
    </section>
  )
}
