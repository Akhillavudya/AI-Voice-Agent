/**
 * The demo. Two ways to hear it: watch the scripted call replay, or — when the stack
 * is running in mock mode — open the browser call page in apps/voice and actually talk
 * to it with a microphone and no API keys at all.
 *
 * That second one is the demo that matters, and it is why mock mode is a
 * non-negotiable rather than a convenience (CLAUDE.md #5).
 */

import type { Metadata } from 'next'
import Link from 'next/link'
import { LiveCall } from '@/components/marketing/live-call'
import { webEnv } from '@/lib/env'

export const metadata: Metadata = {
  title: 'Demo',
  description:
    'Watch a booking happen end to end, tool calls included — or open the browser call page and talk to Nova yourself.',
}

export default function DemoPage() {
  const env = webEnv()
  const mockCallUrl = `${env.voicePublicUrl}/dev/call`

  return (
    <>
      <section className="nv-section" style={{ borderTop: 0 }}>
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">Demo</p>
            <h2>A booking, from &ldquo;hello&rdquo; to a row in the diary</h2>
            <p>
              This is a replay of a real call shape, at four times the speed. The chips are
              tool calls — the same ones that run against your database in production.
            </p>
          </div>

          <div style={{ maxWidth: '46rem' }}>
            <LiveCall />
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-section__head">
            <p className="nv-eyebrow">Talk to it</p>
            <h2>Use your own microphone, with no account and no API keys</h2>
            <p>
              If you are running Nova locally in mock mode, the voice server serves a call
              page in your browser. Speak into it and the AI books a real row in your local
              database — the same code path a phone call takes, minus the phone company.
            </p>
          </div>

          <div className="nv-card" style={{ maxWidth: '46rem' }}>
            <div className="nv-card__body">
              {env.isMock ? (
                <>
                  <p style={{ marginBottom: 'var(--sp-4)' }}>
                    Mock mode is on. Start the voice server with <code>pnpm dev</code> and
                    open the call page.
                  </p>
                  <a className="nv-btn nv-btn--primary" href={mockCallUrl}>
                    Open the browser call page
                  </a>
                  <p className="nv-small nv-muted" style={{ marginTop: 'var(--sp-3)' }}>
                    {mockCallUrl}
                  </p>
                </>
              ) : (
                <>
                  <p style={{ marginBottom: 'var(--sp-4)' }}>
                    This deployment is running against live providers, so the browser call
                    page is switched off. Create an account and use the test panel in the
                    receptionist settings, or ask Nova to ring your phone.
                  </p>
                  <Link className="nv-btn nv-btn--primary" href="/signup">
                    Create an account
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="nv-section">
        <div className="nv-shell">
          <div className="nv-cta">
            <h2>Or point a number at it and see what your phone has been missing</h2>
            <p>Fourteen days free. Keep your existing number — you only forward it.</p>
            <Link className="nv-btn nv-btn--primary nv-btn--lg" href="/signup">
              Start free
            </Link>
          </div>
        </div>
      </section>
    </>
  )
}
