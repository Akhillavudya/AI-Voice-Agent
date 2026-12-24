/**
 * The landing page. The hero is the product's own thesis from MASTER-PLAN 1.1 — a
 * phone number that answers, understands, and writes to a database — and the panel
 * beside it is that sentence happening, tool calls included.
 */

import type { Metadata } from 'next'
import Link from 'next/link'
import { LiveCall } from '@/components/marketing/live-call'
import { INDUSTRIES } from '@/lib/industries'
import { PLANS } from '@/lib/plans'
import { money } from '@/lib/format'

export const metadata: Metadata = {
  title: 'Nova Reception — a phone number that answers, understands, and books',
  description:
    'Nova answers your business phone in your name, checks your real diary before it speaks, books the appointment, and puts the caller in your dashboard. Inbound only. From ₹2,499 a month.',
}

const FEATURES = [
  {
    key: 'check_availability',
    title: 'Books against the real diary',
    body: 'Nova reads your services, your staff schedules, your buffers and your holidays before it offers a time. The slot it offers is a slot that exists.',
  },
  {
    key: 'book_appointment',
    title: 'Holds the slot while you decide',
    body: 'The moment a time is offered it is reserved for 90 seconds. Two callers cannot be sold the same 3:30 pm, and the database refuses it even if the model tries.',
  },
  {
    key: 'capture_lead',
    title: 'Keeps the ones who did not book',
    body: 'A caller who asks the price and says they will think about it becomes a lead with their number, their interest and what they were quoted.',
  },
  {
    key: 'transfer_to_human',
    title: 'Knows when to hand over',
    body: '"Talk to a person" always works. Angry callers, unfamiliar questions and anything outside the script go straight to your phone.',
  },
  {
    key: 'search_knowledge',
    title: 'Answers from what you wrote',
    body: 'Parking, insurance, walk-in policy, the ladies-only hour. You write it once; Nova answers it every time and says it does not know when you have not.',
  },
  {
    key: 'get_business_info',
    title: 'Never invents a price',
    body: 'If a number did not come from your database, Nova will not say it. That is enforced in the tool layer, not requested in a prompt.',
  },
] as const

const STEPS = [
  {
    n: '01',
    title: 'Point your number at Nova',
    body: 'Keep the number on your board and your Google listing. You forward it, or we give you a new +91 number — either way calls arrive at Nova and land in your dashboard.',
  },
  {
    n: '02',
    title: 'Set up in about ten minutes',
    body: 'Pick your industry and Nova prefills your services, prices, hours and the questions your callers ask. You correct what is wrong instead of typing it all in.',
  },
  {
    n: '03',
    title: 'Test it before anyone else does',
    body: 'Type at the agent in your dashboard and watch it call real tools against your real data. When you are happy, press the button and it rings your phone.',
  },
  {
    n: '04',
    title: 'Read what happened',
    body: 'Every call arrives with a transcript, the tools it ran, a summary, the intent, and the booking it made. You find out what your phone has been doing all day.',
  },
] as const

const FAQS = [
  {
    q: 'Does the caller know it is an AI?',
    a: 'Yes, in the first sentence, every time. It is written into the greeting and the database refuses to store a greeting that leaves it out. That is a DPDP requirement and it is also the reason callers stay on the line instead of feeling tricked.',
  },
  {
    q: 'What happens if it does not know the answer?',
    a: 'It says so and offers to take a message or put you through. Nova is built so that it cannot state a price, an opening time or an availability that did not come out of your data.',
  },
  {
    q: 'Can it speak Hinglish?',
    a: 'Yes. English and Hinglish are what v1 handles, which covers the way most tier-1 and tier-2 callers actually speak.',
  },
  {
    q: 'Are calls recorded?',
    a: 'Only if you switch recording on, and only after the caller is asked and agrees. Recording is off by default, consent is logged with a hash of the exact words used, and a caller who declines is still served.',
  },
  {
    q: 'Will it call my customers?',
    a: 'No. Nova only answers. Outbound marketing calls in India need DLT registration and a different compliance regime, and we are deliberately not in that business.',
  },
  {
    q: 'What if the AI runs away with my money?',
    a: 'Every business has a daily minute cap and a daily cost cap. When either is reached Nova stops answering as an AI and forwards to your phone instead. You set the caps and you see them in the dashboard.',
  },
] as const

export default function HomePage() {
  return (
    <>
      <section className="nv-hero">
        <div className="nv-shell nv-hero__grid">
          <div>
            <p className="nv-eyebrow">AI receptionist · inbound only · India</p>
            <h1>
              A phone number that answers, understands, and <em>books</em>.
            </h1>
            <p className="nv-hero__sub">
              Nova picks up in your business&rsquo;s name, checks your real diary before it
              says a word, books the appointment, and has the caller in your dashboard
              before they have hung up.
            </p>
            <div className="nv-hero__cta">
              <Link className="nv-btn nv-btn--primary nv-btn--lg" href="/signup">
                Start free for 14 days
              </Link>
              <Link className="nv-btn nv-btn--lg" href="/demo">
                Hear a call first
              </Link>
            </div>

            <dl className="nv-hero__trust">
              <div>
                <dt className="nv-visually-hidden">Reply time</dt>
                <dd style={{ margin: 0 }}>
                  <b>&lt; 0.8 s</b>
                  From the caller stopping to the first word back
                </dd>
              </div>
              <div>
                <dt className="nv-visually-hidden">Availability</dt>
                <dd style={{ margin: 0 }}>
                  <b>24 × 7</b>
                  Sundays, festivals and 11 pm included
                </dd>
              </div>
              <div>
                <dt className="nv-visually-hidden">Accuracy</dt>
                <dd style={{ margin: 0 }}>
                  <b>0</b>
                  Prices it made up. Facts come from your data or not at all
                </dd>
              </div>
            </dl>
          </div>

          <div>
            <LiveCall />
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">On the call</p>
            <h2>Six things it does that an answering machine cannot</h2>
            <p>
              Every one of these is a tool the agent calls against your database. The chips
              in the transcript above are the same tools, running.
            </p>
          </div>

          <div className="nv-features">
            {FEATURES.map((feature) => (
              <article className="nv-feature" key={feature.key}>
                <span className="nv-feature__key">{feature.key}</span>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="nv-section" id="how">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">How it works</p>
            <h2>Four steps, and the third one is the one that convinces you</h2>
          </div>

          <div className="nv-steps">
            {STEPS.map((step) => (
              <article className="nv-step" key={step.n}>
                <span className="nv-step__n">{step.n}</span>
                <div>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </div>
              </article>
            ))}
          </div>

          <p style={{ marginTop: 'var(--sp-5)' }}>
            <Link className="nv-btn" href="/how-it-works">
              The long version
            </Link>
          </p>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">Industries</p>
            <h2>Set up with your trade&rsquo;s services, prices and hours already filled in</h2>
            <p>
              Pick what you do and Nova starts with a service list and an opening-hours
              pattern that fits it. You correct what is wrong rather than typing it all in.
            </p>
          </div>

          <div className="nv-industries">
            {INDUSTRIES.map((industry) => (
              <Link className="nv-industry" href={`/industries/${industry.slug}`} key={industry.slug}>
                <strong>{industry.name}</strong>
                <span>{industry.missedCallCost}</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="nv-section" id="pricing">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">Pricing</p>
            <h2>Billed by the minute your customers actually spend talking</h2>
            <p>
              A forty-second wrong number and a nine-minute booking are not the same
              product, so they are not billed the same. Every plan includes a bundle of
              talk minutes; past that it is {money(600)} a minute.
            </p>
          </div>

          <div className="nv-plans">
            {PLANS.map((plan) => (
              <article
                className={`nv-plan${plan.featured === true ? ' nv-plan--featured' : ''}`}
                key={plan.id}
              >
                <div>
                  <h3>{plan.name}</h3>
                  <p className="nv-small nv-muted">{plan.tagline}</p>
                </div>
                <p className="nv-plan__price">
                  {money(plan.priceMinor)} <small>/month</small>
                </p>
                <p className="nv-small nv-muted">
                  {plan.includedMinutes.toLocaleString('en-IN')} talk minutes included
                </p>
                <Link
                  className={`nv-btn ${plan.featured === true ? 'nv-btn--primary' : ''}`}
                  href={`/signup?plan=${plan.id}`}
                >
                  Choose {plan.name}
                </Link>
              </article>
            ))}
          </div>

          <p style={{ marginTop: 'var(--sp-5)' }}>
            <Link className="nv-btn" href="/pricing">
              Compare the plans
            </Link>
          </p>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">Questions</p>
            <h2>The six things every owner asks first</h2>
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
            <h2>Find out what your phone has been doing all day</h2>
            <p>
              Fourteen days free, no card. Set it up in ten minutes, test it by typing at
              it, and only point your real number at it when you are convinced.
            </p>
            <Link className="nv-btn nv-btn--primary nv-btn--lg" href="/signup">
              Start free
            </Link>
          </div>
        </div>
      </section>

      <script
        type="application/ld+json"
        // Static, hand-written, no user input. Rich results for the FAQ block.
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: FAQS.map((faq) => ({
              '@type': 'Question',
              name: faq.q,
              acceptedAnswer: { '@type': 'Answer', text: faq.a },
            })),
          }),
        }}
      />
    </>
  )
}
