/**
 * How it works, at the level of detail an owner who is about to hand over their phone
 * number wants. The hard part of this product is the eighteen seconds between "3:30
 * works for you?" and "yes" — so that gets its own section rather than being buried.
 */

import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'How it works',
  description:
    'What happens between a customer dialling your number and an appointment appearing in your diary — including what stops two callers being sold the same slot.',
}

const PHASES = [
  {
    n: '01',
    title: 'The call arrives',
    body: 'Your number rings. Nova checks which business it belongs to, checks that the account has not hit its daily spend cap, and answers — with the AI disclosure in the first sentence, because that is the law and because it is the polite thing to do.',
  },
  {
    n: '02',
    title: 'It listens while it thinks',
    body: 'Speech goes straight to a realtime model, so the reply starts before the caller has finished exhaling. If the caller interrupts, Nova stops mid-word — the audio already queued at the phone company is thrown away, not played out.',
  },
  {
    n: '03',
    title: 'It asks your database before it speaks',
    body: 'Availability, prices, opening hours, staff names, your FAQ answers: each one is a tool call against your data with your business id injected server-side. The caller cannot supply one, and the agent has no way to answer from memory.',
  },
  {
    n: '04',
    title: 'It holds the slot it just offered',
    body: 'The instant Nova says "6:30 works", 6:30 is reserved for ninety seconds under a token the model never sees. If the caller says yes, the hold becomes the booking. If they hesitate past ninety seconds, it quietly returns to the pool.',
  },
  {
    n: '05',
    title: 'The database has the final word',
    body: 'Two callers can still say yes at the same instant. Postgres refuses the second one with an exclusion constraint on the appointment range, and Nova hears the refusal and offers the next slot instead of confirming something that did not happen.',
  },
  {
    n: '06',
    title: 'You get the whole story',
    body: 'The call closes with a transcript, every tool it ran and how long each took, a written summary, the detected intent, and the row it created. Nothing about the call is a black box.',
  },
] as const

const LADDER = [
  ['A tool is slow', 'Nova says "one moment, let me check" and waits. Silence is the failure mode we refuse.'],
  ['A tool fails', 'It tries once more, then offers to take a message rather than guessing.'],
  ['The caller is upset', '"Talk to a person" always works, at any point, and rings your escalation number.'],
  ['The model loops', 'Twenty-five tool calls or fifteen minutes ends the call politely. A stuck model bills by the second.'],
  ['The daily cap is hit', 'Nova stops answering as an AI. Calls forward to your phone or take a voicemail.'],
] as const

export default function HowItWorksPage() {
  return (
    <>
      <section className="nv-section" style={{ borderTop: 0 }}>
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">How it works</p>
            <h2>From a ringing phone to a row in your diary</h2>
            <p>
              Six phases. The interesting ones are four and five, and they are the reason
              this books appointments rather than promising them.
            </p>
          </div>

          <div className="nv-steps">
            {PHASES.map((phase) => (
              <article className="nv-step" key={phase.n}>
                <span className="nv-step__n">{phase.n}</span>
                <div>
                  <h3>{phase.title}</h3>
                  <p>{phase.body}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">When something goes wrong</p>
            <h2>There is a written answer for every way this can fail</h2>
            <p>
              Every step down this ladder is a defined behaviour, not a hope. The worst
              outcome we allow is a polite transfer; the one we never allow is silence.
            </p>
          </div>

          <div className="nv-card">
            <div className="nv-tablewrap">
              <table className="nv-table">
                <caption className="nv-visually-hidden">Failure ladder</caption>
                <thead>
                  <tr>
                    <th scope="col">Situation</th>
                    <th scope="col">What the caller hears</th>
                  </tr>
                </thead>
                <tbody>
                  {LADDER.map(([situation, behaviour]) => (
                    <tr key={situation}>
                      <th
                        scope="row"
                        style={{
                          fontWeight: 550,
                          textTransform: 'none',
                          letterSpacing: 0,
                          fontSize: 'var(--t-body)',
                        }}
                      >
                        {situation}
                      </th>
                      <td style={{ whiteSpace: 'normal', paddingTop: 10, paddingBottom: 10 }}>
                        {behaviour}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-cta">
            <h2>Watch it run against your own data</h2>
            <p>
              Set up your services, then type at the agent in your dashboard. Every tool
              call appears as you go, with what it returned and how long it took.
            </p>
            <div className="nv-inline" style={{ justifyContent: 'center' }}>
              <Link className="nv-btn nv-btn--primary nv-btn--lg" href="/signup">
                Start free
              </Link>
              <Link className="nv-btn nv-btn--lg" href="/demo">
                Try the demo call
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  )
}
