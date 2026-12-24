/**
 * The legal pages. Written as data rather than four near-identical page files, because
 * they share a layout and differ only in prose.
 *
 * These are templates a business fills in and a lawyer reviews, and the page says so.
 * The compliance page is the one that closes deals (MASTER-PLAN section 8) so it is
 * specific about DPDP, TRAI and what is actually built, not a page of reassurance.
 */

import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

interface Section {
  readonly heading: string
  readonly paragraphs: readonly string[]
  readonly bullets?: readonly string[]
}

interface LegalDoc {
  readonly slug: string
  readonly title: string
  readonly summary: string
  readonly updated: string
  readonly sections: readonly Section[]
}

const DOCS: readonly LegalDoc[] = [
  {
    slug: 'privacy',
    title: 'Privacy',
    summary: 'What we hold, why we hold it, and how to get it back or get rid of it.',
    updated: '24 August 2026',
    sections: [
      {
        heading: 'Who is responsible for what',
        paragraphs: [
          'When a customer calls a business using Nova, that business is the Data Fiduciary under the Digital Personal Data Protection Act 2023. Nova Reception is a Data Processor acting on that business’s instructions. Our telephony and model providers are sub-processors, listed in the data processing agreement.',
          'This means the business decides what is collected and for how long; we build the controls and hold the data securely on their behalf.',
        ],
      },
      {
        heading: 'What we hold about a caller',
        paragraphs: ['For an inbound call, at most:'],
        bullets: [
          'the calling number, in E.164 form',
          'the name the caller gives, if they give one',
          'a transcript of the conversation, and the appointment or lead it produced',
          'an audio recording, only where the business has switched recording on and the caller has agreed',
          'a consent record, including a hash of the exact words the caller was read',
        ],
      },
      {
        heading: 'How long we keep it',
        paragraphs: [
          'Transcripts default to 180 days and recordings to 90 days. Each business can shorten these, and a nightly job hard-deletes anything past the limit. Consent records and aggregate call counts survive erasure — deleting the consent log would destroy the evidence that consent was given.',
        ],
      },
      {
        heading: 'Getting your data, or getting it deleted',
        paragraphs: [
          'A caller can ask the business they called for an export or an erasure by phone number. Erasure blanks the caller’s name, number, notes and transcript text, and stamps the record as erased. Ask the business directly; every Nova account has a one-click export and erasure tool for exactly this.',
        ],
      },
      {
        heading: 'Contact',
        paragraphs: [
          'Write to privacy@novareception.in. If your complaint is about a business that uses Nova rather than about Nova itself, tell us and we will route it to the right Data Fiduciary.',
        ],
      },
    ],
  },
  {
    slug: 'terms',
    title: 'Terms of service',
    summary: 'The agreement between Nova Reception and the business using it.',
    updated: '24 August 2026',
    sections: [
      {
        heading: 'What the service is',
        paragraphs: [
          'Nova answers inbound telephone calls on your behalf, using the services, prices, staff and answers that you configure. It books, reschedules and cancels appointments in your account, captures leads, and transfers calls to a number you nominate.',
          'Nova does not place outbound calls. If you need outbound reminders or marketing calls, that is a different product with a different regulatory regime, and this service will not do it.',
        ],
      },
      {
        heading: 'What you are responsible for',
        paragraphs: ['You are the Data Fiduciary for your callers. Concretely, you agree to:'],
        bullets: [
          'keep your services, prices and hours accurate — the agent repeats what you enter',
          'not remove the AI disclosure from your greeting',
          'obtain consent before switching call recording on',
          'nominate a real transfer number that a person answers',
          'use the service only for the business you registered',
        ],
      },
      {
        heading: 'Billing',
        paragraphs: [
          'Plans bill monthly in advance. Talk minutes past the included bundle bill in arrears at the published overage rate. Your daily spend caps are yours to set; we will not raise them for you.',
          'You can cancel at any time from the billing page. Cancellation takes effect at the end of the period you have paid for, and your data stays exportable for thirty days after that.',
        ],
      },
      {
        heading: 'Availability and limits',
        paragraphs: [
          'Calls are capped at fifteen minutes each. When a daily spend cap is reached, calls forward to your escalation number or take a voicemail rather than being answered by the AI.',
          'We do not promise that the agent will handle every call correctly. It is built to hand over to a person when it is unsure, and that is the guarantee we make instead.',
        ],
      },
      {
        heading: 'Governing law',
        paragraphs: ['These terms are governed by the laws of India, with courts in Bengaluru.'],
      },
    ],
  },
  {
    slug: 'dpa',
    title: 'Data processing agreement',
    summary: 'The processor terms, and the sub-processors we use.',
    updated: '24 August 2026',
    sections: [
      {
        heading: 'Roles',
        paragraphs: [
          'You are the Data Fiduciary. Nova Reception is your Data Processor. We process personal data only on your documented instructions, which for this service means: answering your calls and writing the results into your account.',
        ],
      },
      {
        heading: 'Sub-processors',
        paragraphs: ['We use the following sub-processors. We will tell you before we add one.'],
        bullets: [
          'Exotel (India) — inbound telephony and call media',
          'Twilio (US) — telephony for accounts outside India',
          'OpenAI — speech recognition, language model and speech synthesis',
          'Neon — managed Postgres, hosted in an Indian region where available',
          'Cloudflare R2 — call recordings, where recording is enabled',
          'Resend — transactional email',
          'Razorpay — payments',
        ],
      },
      {
        heading: 'Security measures',
        paragraphs: [
          'Row-level security in the database scoped per business, so one tenant’s query cannot return another tenant’s row even if application code is wrong. Encryption in transit and at rest. Access to production data limited to named staff and logged.',
        ],
      },
      {
        heading: 'Assistance with data subject rights',
        paragraphs: [
          'Export and erasure by phone number are built into your dashboard, so most requests need nothing from us. Where a request cannot be served that way, write to privacy@novareception.in and we will respond within seven days.',
        ],
      },
      {
        heading: 'Breach notification',
        paragraphs: [
          'We will notify you without undue delay and in any event within 72 hours of becoming aware of a personal data breach affecting your callers, with what we know at the time rather than waiting for a complete picture.',
        ],
      },
    ],
  },
  {
    slug: 'compliance',
    title: 'DPDP and TRAI compliance',
    summary: 'What Indian law requires of a voice AI, and what we actually built for it.',
    updated: '24 August 2026',
    sections: [
      {
        heading: 'Why inbound-only is a compliance decision',
        paragraphs: [
          'TRAI governs whether you may place a commercial call at all: DLT registration, 140/160-series numbering, DND scrubbing. Inbound receptionist calls largely sidestep that regime. The moment a product adds outbound reminders it enters DLT territory, which is exactly why outbound is not in this product.',
        ],
      },
      {
        heading: 'AI disclosure in the first sentence',
        paragraphs: [
          'The greeting must tell the caller they are speaking to an AI, and it is not a checkbox you can clear. The greeting template is validated against a list of disclosure phrases, and the database itself refuses to store one without a match. A rule a business can configure away is not a control.',
        ],
      },
      {
        heading: 'Recording consent, separately and explicitly',
        paragraphs: [
          'Recording is off by default for every business. When it is switched on, the agent asks before recording starts and logs the answer. A caller who declines is served exactly as before, unrecorded. Transcripts follow the same rule.',
        ],
      },
      {
        heading: 'The consent log, and why the hash matters',
        paragraphs: [
          'Every consent event is appended to a log that cannot be edited or deleted: type, whether it was granted, when, by what method, and a SHA-256 hash of the exact notice text the caller heard. The hash is what makes the log auditable — it proves not merely that someone consented, but what they consented to.',
        ],
      },
      {
        heading: 'Retention and erasure',
        paragraphs: [
          'Transcripts default to 180 days and recordings to 90, configurable per business with a floor. Erasure by phone number blanks personal data across customers, leads and transcripts, and deliberately preserves the consent log and aggregate usage counts.',
        ],
      },
      {
        heading: 'A person, at any point',
        paragraphs: [
          '"Talk to a person" always works. It is a tool the agent can always call, it is never disabled by configuration, and if the transfer fails the caller is offered a voicemail rather than being left with the AI.',
        ],
      },
      {
        heading: 'Not legal advice',
        paragraphs: [
          'This page describes what the product does. It is not legal advice, and you should have an Indian lawyer review your own use before you take paying customers.',
        ],
      },
    ],
  },
]

interface PageProps {
  params: Promise<{ doc: string }>
}

export function generateStaticParams(): { doc: string }[] {
  return DOCS.map((doc) => ({ doc: doc.slug }))
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { doc } = await params
  const found = DOCS.find((d) => d.slug === doc)
  if (found === undefined) return { title: 'Not found' }
  return { title: found.title, description: found.summary }
}

export default async function LegalPage({ params }: PageProps) {
  const { doc } = await params
  const found = DOCS.find((d) => d.slug === doc)
  if (found === undefined) notFound()

  return (
    <section className="nv-section" style={{ borderTop: 0 }}>
      <div className="nv-shell">
        <div className="nv-section__head">
          <p className="nv-eyebrow">Legal · updated {found.updated}</p>
          <h2>{found.title}</h2>
          <p>{found.summary}</p>
        </div>

        <div className="nv-prose">
          {found.sections.map((section) => (
            <div key={section.heading}>
              <h3>{section.heading}</h3>
              {section.paragraphs.map((paragraph) => (
                <p key={paragraph.slice(0, 40)}>{paragraph}</p>
              ))}
              {section.bullets === undefined ? null : (
                <ul>
                  {section.bullets.map((bullet) => (
                    <li key={bullet}>{bullet}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}

          <p style={{ marginTop: 'var(--sp-6)' }}>
            {DOCS.filter((d) => d.slug !== found.slug).map((other, i) => (
              <span key={other.slug}>
                {i === 0 ? '' : ' · '}
                <Link href={`/legal/${other.slug}`}>{other.title}</Link>
              </span>
            ))}
          </p>
        </div>
      </div>
    </section>
  )
}
