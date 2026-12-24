'use client'

/**
 * The "ring my phone" control. Confirms before dialling, because this places a real
 * call that costs real money, and states plainly what happened either way.
 */

import { useState } from 'react'

type Outcome =
  | { kind: 'browser'; url: string }
  | { kind: 'ringing'; to: string; providerRef: string | null }
  | { kind: 'unconfigured'; missing: string; message: string }
  | { kind: 'failed'; message: string }
  | { error: { code: string; message: string } }

export function CallMe({
  businessSlug,
  defaultNumber,
}: {
  businessSlug: string
  defaultNumber: string
}) {
  const [number, setNumber] = useState(defaultNumber)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  return (
    <div>
      <form
        className="nv-inline"
        onSubmit={(event) => {
          event.preventDefault()
          if (busy || number.trim().length === 0) return
          setBusy(true)
          setOutcome(null)
          void fetch(`/api/app/${businessSlug}/test-call`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ to: number.trim() }),
          })
            .then(async (response) => (await response.json()) as Outcome)
            .then(setOutcome)
            .catch(() => setOutcome({ kind: 'failed', message: 'Could not reach the server.' }))
            .finally(() => setBusy(false))
        }}
      >
        <label className="nv-visually-hidden" htmlFor="call-me-number">
          Number to ring
        </label>
        <input
          className="nv-input"
          id="call-me-number"
          value={number}
          onChange={(event) => setNumber(event.target.value)}
          inputMode="tel"
          placeholder="98765 43210"
          style={{ maxWidth: '14rem' }}
        />
        <button className="nv-btn nv-btn--primary" type="submit" disabled={busy}>
          {busy ? 'Dialling…' : 'Ring my phone'}
        </button>
      </form>

      {outcome === null ? null : (
        <div
          className={`nv-alert ${
            'error' in outcome || outcome.kind === 'failed'
              ? 'nv-alert--error'
              : outcome.kind === 'unconfigured'
                ? 'nv-alert--warn'
                : 'nv-alert--ok'
          }`}
          role="status"
          style={{ marginTop: 'var(--sp-3)' }}
        >
          <div>
            {'error' in outcome ? (
              outcome.error.message
            ) : outcome.kind === 'browser' ? (
              <>
                Mock mode has no phone company, so the honest test is the browser call
                page — a real microphone, a real conversation, and a real booking in your
                database.{' '}
                <a href={outcome.url} target="_blank" rel="noreferrer">
                  Open it
                </a>
                .
              </>
            ) : outcome.kind === 'ringing' ? (
              <>Your phone should be ringing on {outcome.to}. Answer it and talk to Nova.</>
            ) : outcome.kind === 'unconfigured' ? (
              <>
                <strong style={{ display: 'block' }}>Missing: {outcome.missing}</strong>
                {outcome.message}
              </>
            ) : (
              outcome.message
            )}
          </div>
        </div>
      )}
    </div>
  )
}
