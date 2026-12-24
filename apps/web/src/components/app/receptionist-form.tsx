'use client'

/**
 * The receptionist's settings. Changes take effect on the next call — there is no
 * publish step, which is why the greeting field validates as you type rather than
 * after you save.
 */

import { useActionState, useState } from 'react'
import type { ActionResult } from '@/lib/business'
import { DISCLOSURE_HELP, hasDisclosure } from '@/lib/compliance'

export interface ConfigDraft {
  readonly agentName: string
  readonly greetingTemplate: string
  readonly persona: string
  readonly voiceId: string
  readonly language: string
  readonly speakingRate: string
  readonly maxResponseWords: number
  readonly allowBooking: boolean
  readonly allowCancel: boolean
  readonly allowReschedule: boolean
  readonly escalationNumber: string
  readonly voicemailMessage: string
  readonly customInstructions: string
  readonly slotGranularityMin: number
  readonly minNoticeMinutes: number
  readonly maxAdvanceDays: number
}

const PERSONAS = [
  { value: 'friendly', label: 'Friendly', hint: 'Warm and chatty. Salons, gyms, studios.' },
  { value: 'professional', label: 'Professional', hint: 'Calm and precise. Clinics, labs.' },
  { value: 'luxury', label: 'Luxury', hint: 'Unhurried and deferential. High-end spas.' },
  { value: 'casual', label: 'Casual', hint: 'Relaxed. Workshops, repair shops.' },
  { value: 'concise', label: 'Concise', hint: 'Short answers, no small talk. Busy lines.' },
] as const

export function ReceptionistForm({
  businessSlug,
  draft,
  canEdit,
  action,
}: {
  businessSlug: string
  draft: ConfigDraft
  canEdit: boolean
  action: (formData: FormData) => Promise<ActionResult>
}) {
  const [greeting, setGreeting] = useState(draft.greetingTemplate)
  const [state, submit, pending] = useActionState<ActionResult | null, FormData>(
    async (_previous, formData) => action(formData),
    null,
  )

  const disclosed = hasDisclosure(greeting)

  return (
    <form action={submit}>
      <input type="hidden" name="businessSlug" value={businessSlug} />
      <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
        {state === null ? null : (
          <div
            className={`nv-alert ${state.ok ? 'nv-alert--ok' : 'nv-alert--error'}`}
            role={state.ok ? 'status' : 'alert'}
          >
            <div>{state.ok ? (state.message ?? 'Saved.') : state.message}</div>
          </div>
        )}

        <div className="nv-cols nv-cols--2">
          <div className="nv-field">
            <label className="nv-field__label" htmlFor="cfg-name">
              What it calls itself
            </label>
            <input
              className="nv-input"
              id="cfg-name"
              name="agentName"
              defaultValue={draft.agentName}
              maxLength={40}
              required
            />
          </div>

          <div className="nv-field">
            <label className="nv-field__label" htmlFor="cfg-persona">
              Manner
            </label>
            <select
              className="nv-select"
              id="cfg-persona"
              name="persona"
              defaultValue={draft.persona}
            >
              {PERSONAS.map((persona) => (
                <option value={persona.value} key={persona.value}>
                  {persona.label} — {persona.hint}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="nv-field">
          <label className="nv-field__label" htmlFor="cfg-greeting">
            First thing it says
          </label>
          <textarea
            className="nv-textarea"
            id="cfg-greeting"
            name="greetingTemplate"
            value={greeting}
            onChange={(event) => setGreeting(event.target.value)}
            maxLength={400}
            required
            aria-describedby="cfg-greeting-hint"
            style={{ minHeight: 80 }}
          />
          <span
            className={disclosed ? 'nv-field__hint' : 'nv-field__error'}
            id="cfg-greeting-hint"
            role={disclosed ? undefined : 'alert'}
          >
            {disclosed
              ? 'Contains the AI disclosure. Good — this is required on every call.'
              : DISCLOSURE_HELP}
          </span>
        </div>

        <div className="nv-field">
          <label className="nv-field__label" htmlFor="cfg-voicemail">
            If nobody can take the call
          </label>
          <textarea
            className="nv-textarea"
            id="cfg-voicemail"
            name="voicemailMessage"
            defaultValue={draft.voicemailMessage}
            maxLength={400}
            required
            style={{ minHeight: 70 }}
          />
        </div>

        <div className="nv-cols nv-cols--2">
          <div>
            <h3 style={{ fontSize: '1rem', margin: '0 0 var(--sp-2)' }}>What it may do</h3>
            <label className="nv-switch">
              <input type="checkbox" name="allowBooking" defaultChecked={draft.allowBooking} />
              <span className="nv-switch__text">
                <span>Book appointments</span>
                <span className="nv-field__hint">
                  Off, and Nova takes a message instead of offering times.
                </span>
              </span>
            </label>
            <label className="nv-switch">
              <input type="checkbox" name="allowReschedule" defaultChecked={draft.allowReschedule} />
              <span className="nv-switch__text">
                <span>Move appointments</span>
              </span>
            </label>
            <label className="nv-switch">
              <input type="checkbox" name="allowCancel" defaultChecked={draft.allowCancel} />
              <span className="nv-switch__text">
                <span>Cancel appointments</span>
              </span>
            </label>

            <div className="nv-field" style={{ marginTop: 'var(--sp-4)' }}>
              <label className="nv-field__label" htmlFor="cfg-escalation">
                Transfer calls to
              </label>
              <input
                className="nv-input"
                id="cfg-escalation"
                name="escalationNumber"
                defaultValue={draft.escalationNumber}
                inputMode="tel"
                placeholder="98765 43210"
                aria-describedby="cfg-escalation-hint"
              />
              <span className="nv-field__hint" id="cfg-escalation-hint">
                Where &ldquo;talk to a person&rdquo; goes. Leave it empty and Nova offers to
                take a message instead — but a real number is better.
              </span>
            </div>
          </div>

          <div>
            <h3 style={{ fontSize: '1rem', margin: '0 0 var(--sp-2)' }}>How it books</h3>

            <div className="nv-field">
              <label className="nv-field__label" htmlFor="cfg-granularity">
                Offer times every
              </label>
              <select
                className="nv-select"
                id="cfg-granularity"
                name="slotGranularityMin"
                defaultValue={String(draft.slotGranularityMin)}
              >
                {[5, 10, 15, 20, 30, 60].map((value) => (
                  <option value={String(value)} key={value}>
                    {value} minutes
                  </option>
                ))}
              </select>
            </div>

            <div className="nv-field">
              <label className="nv-field__label" htmlFor="cfg-notice">
                Shortest notice (minutes)
              </label>
              <input
                className="nv-input"
                id="cfg-notice"
                name="minNoticeMinutes"
                type="number"
                min={0}
                max={10080}
                step={15}
                defaultValue={draft.minNoticeMinutes}
                aria-describedby="cfg-notice-hint"
              />
              <span className="nv-field__hint" id="cfg-notice-hint">
                Nova will not offer a slot sooner than this. Sixty minutes is typical.
              </span>
            </div>

            <div className="nv-field">
              <label className="nv-field__label" htmlFor="cfg-advance">
                Book up to (days ahead)
              </label>
              <input
                className="nv-input"
                id="cfg-advance"
                name="maxAdvanceDays"
                type="number"
                min={1}
                max={365}
                defaultValue={draft.maxAdvanceDays}
              />
            </div>
          </div>
        </div>

        <details style={{ marginTop: 'var(--sp-4)' }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Voice and wording</summary>
          <div className="nv-cols nv-cols--2" style={{ marginTop: 'var(--sp-3)' }}>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="cfg-voice">
                Voice
              </label>
              <input
                className="nv-input"
                id="cfg-voice"
                name="voiceId"
                defaultValue={draft.voiceId}
                maxLength={40}
              />
            </div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="cfg-language">
                Language
              </label>
              <select
                className="nv-select"
                id="cfg-language"
                name="language"
                defaultValue={draft.language}
              >
                <option value="en-IN">English (India)</option>
                <option value="en-GB">English (UK)</option>
                <option value="en-US">English (US)</option>
                <option value="hi-IN">Hindi</option>
              </select>
            </div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="cfg-rate">
                Speaking rate
              </label>
              <input
                className="nv-input"
                id="cfg-rate"
                name="speakingRate"
                type="number"
                min={0.5}
                max={2}
                step={0.05}
                defaultValue={draft.speakingRate}
              />
            </div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="cfg-words">
                Reply length (words)
              </label>
              <input
                className="nv-input"
                id="cfg-words"
                name="maxResponseWords"
                type="number"
                min={10}
                max={120}
                defaultValue={draft.maxResponseWords}
                aria-describedby="cfg-words-hint"
              />
              <span className="nv-field__hint" id="cfg-words-hint">
                Shorter is better on the phone. Forty-five words is about ten seconds.
              </span>
            </div>
          </div>

          <div className="nv-field">
            <label className="nv-field__label" htmlFor="cfg-custom">
              Anything else Nova should know
            </label>
            <textarea
              className="nv-textarea"
              id="cfg-custom"
              name="customInstructions"
              defaultValue={draft.customInstructions}
              maxLength={4000}
              aria-describedby="cfg-custom-hint"
            />
            <span className="nv-field__hint" id="cfg-custom-hint">
              House rules, not facts. Facts belong in services and knowledge, where Nova
              can quote them — anything written here is guidance, and it will still refuse
              to state a price it was not given.
            </span>
          </div>
        </details>

        {canEdit ? (
          <button
            className="nv-btn nv-btn--primary"
            type="submit"
            disabled={pending}
            style={{ marginTop: 'var(--sp-4)' }}
          >
            {pending ? 'Saving…' : 'Save settings'}
          </button>
        ) : (
          <p className="nv-small nv-muted" style={{ marginTop: 'var(--sp-4)' }}>
            Ask an owner or manager to change these.
          </p>
        )}
      </fieldset>
    </form>
  )
}
