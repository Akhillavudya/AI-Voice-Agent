'use client'

/**
 * The editable half of a customer record. Read-only for a `staff` role, because the
 * notes field is where "allergic to ammonia" and "always late" live and those should
 * not change without the owner knowing.
 */

import { useActionState } from 'react'
import type { ActionResult } from '@/lib/business'

export function CustomerNotes({
  businessSlug,
  customerId,
  name,
  email,
  notes,
  tags,
  canEdit,
  action,
}: {
  businessSlug: string
  customerId: string
  name: string
  email: string
  notes: string
  tags: string
  canEdit: boolean
  action: (formData: FormData) => Promise<ActionResult>
}) {
  const [state, submit, pending] = useActionState<ActionResult | null, FormData>(
    async (_previous, formData) => action(formData),
    null,
  )

  if (!canEdit) {
    return (
      <section className="nv-card">
        <header className="nv-card__head">
          <h2 className="nv-card__title">Details</h2>
        </header>
        <div className="nv-card__body">
          <dl className="nv-kv">
            <dt>Email</dt>
            <dd>{email.length === 0 ? '—' : email}</dd>
            <dt>Tags</dt>
            <dd>{tags.length === 0 ? '—' : tags}</dd>
            <dt>Notes</dt>
            <dd>{notes.length === 0 ? '—' : notes}</dd>
          </dl>
          <p className="nv-small nv-muted" style={{ marginTop: 'var(--sp-3)' }}>
            Ask an owner or manager to change these.
          </p>
        </div>
      </section>
    )
  }

  return (
    <section className="nv-card">
      <header className="nv-card__head">
        <h2 className="nv-card__title">Details</h2>
      </header>

      <form className="nv-card__body" action={submit}>
        <input type="hidden" name="businessSlug" value={businessSlug} />
        <input type="hidden" name="customerId" value={customerId} />

        {state === null ? null : (
          <div
            className={`nv-alert ${state.ok ? 'nv-alert--ok' : 'nv-alert--error'}`}
            role={state.ok ? 'status' : 'alert'}
          >
            <div>{state.ok ? (state.message ?? 'Saved.') : state.message}</div>
          </div>
        )}

        <div className="nv-field">
          <label className="nv-field__label" htmlFor="cust-name">
            Name
          </label>
          <input className="nv-input" id="cust-name" name="name" defaultValue={name} maxLength={120} />
        </div>

        <div className="nv-field">
          <label className="nv-field__label" htmlFor="cust-email">
            Email
          </label>
          <input
            className="nv-input"
            id="cust-email"
            name="email"
            type="email"
            defaultValue={email}
            maxLength={160}
          />
        </div>

        <div className="nv-field">
          <label className="nv-field__label" htmlFor="cust-tags">
            Tags
          </label>
          <input
            className="nv-input"
            id="cust-tags"
            name="tags"
            defaultValue={tags}
            maxLength={300}
            aria-describedby="cust-tags-hint"
          />
          <span className="nv-field__hint" id="cust-tags-hint">
            Separate with commas, up to twelve.
          </span>
        </div>

        <div className="nv-field">
          <label className="nv-field__label" htmlFor="cust-notes">
            Notes
          </label>
          <textarea
            className="nv-textarea"
            id="cust-notes"
            name="notes"
            defaultValue={notes}
            maxLength={2000}
            aria-describedby="cust-notes-hint"
          />
          <span className="nv-field__hint" id="cust-notes-hint">
            Only your team sees these. Nova does not read them out.
          </span>
        </div>

        <button className="nv-btn nv-btn--primary" type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save details'}
        </button>
      </form>
    </section>
  )
}
