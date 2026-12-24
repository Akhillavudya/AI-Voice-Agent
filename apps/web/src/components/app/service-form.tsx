'use client'

/**
 * One service, editable. Used both for the "add" form at the top of the page and for
 * the edit panel inside each row, because the two are the same fields and keeping two
 * copies is how a field ends up on one and not the other.
 */

import { useActionState } from 'react'
import type { ActionResult } from '@/lib/business'

export interface ServiceDraft {
  readonly id?: string
  readonly name: string
  readonly description: string
  readonly priceRupees: string
  readonly durationMin: number
  readonly bufferBeforeMin: number
  readonly bufferAfterMin: number
  readonly isActive: boolean
  readonly staffIds: readonly string[]
}

export function ServiceForm({
  businessSlug,
  draft,
  staff,
  action,
  submitLabel,
  idPrefix,
}: {
  businessSlug: string
  draft: ServiceDraft
  staff: readonly { readonly id: string; readonly name: string }[]
  action: (formData: FormData) => Promise<ActionResult>
  submitLabel: string
  idPrefix: string
}) {
  const [state, submit, pending] = useActionState<ActionResult | null, FormData>(
    async (_previous, formData) => action(formData),
    null,
  )

  return (
    <form action={submit}>
      <input type="hidden" name="businessSlug" value={businessSlug} />
      {draft.id === undefined ? null : <input type="hidden" name="serviceId" value={draft.id} />}

      {state === null ? null : (
        <div
          className={`nv-alert ${state.ok ? 'nv-alert--ok' : 'nv-alert--error'}`}
          role={state.ok ? 'status' : 'alert'}
        >
          <div>{state.ok ? (state.message ?? 'Saved.') : state.message}</div>
        </div>
      )}

      <div className="nv-cols nv-cols--2">
        <div>
          <div className="nv-field">
            <label className="nv-field__label" htmlFor={`${idPrefix}-name`}>
              Name
            </label>
            <input
              className="nv-input"
              id={`${idPrefix}-name`}
              name="name"
              defaultValue={draft.name}
              required
              maxLength={120}
            />
          </div>

          <div className="nv-field">
            <label className="nv-field__label" htmlFor={`${idPrefix}-desc`}>
              Description
            </label>
            <input
              className="nv-input"
              id={`${idPrefix}-desc`}
              name="description"
              defaultValue={draft.description}
              maxLength={500}
              aria-describedby={`${idPrefix}-desc-hint`}
            />
            <span className="nv-field__hint" id={`${idPrefix}-desc-hint`}>
              Nova reads this out when a caller asks what the service involves.
            </span>
          </div>

          <div className="nv-cols nv-cols--2">
            <div className="nv-field">
              <label className="nv-field__label" htmlFor={`${idPrefix}-price`}>
                Price (₹)
              </label>
              <input
                className="nv-input"
                id={`${idPrefix}-price`}
                name="price"
                type="number"
                min={0}
                step="0.01"
                defaultValue={draft.priceRupees}
                required
              />
            </div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor={`${idPrefix}-duration`}>
                Minutes
              </label>
              <input
                className="nv-input"
                id={`${idPrefix}-duration`}
                name="durationMin"
                type="number"
                min={5}
                max={600}
                step={5}
                defaultValue={draft.durationMin}
                required
              />
            </div>
          </div>
        </div>

        <div>
          <div className="nv-cols nv-cols--2">
            <div className="nv-field">
              <label className="nv-field__label" htmlFor={`${idPrefix}-before`}>
                Prep before (min)
              </label>
              <input
                className="nv-input"
                id={`${idPrefix}-before`}
                name="bufferBeforeMin"
                type="number"
                min={0}
                max={240}
                step={5}
                defaultValue={draft.bufferBeforeMin}
              />
            </div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor={`${idPrefix}-after`}>
                Clean-up after (min)
              </label>
              <input
                className="nv-input"
                id={`${idPrefix}-after`}
                name="bufferAfterMin"
                type="number"
                min={0}
                max={240}
                step={5}
                defaultValue={draft.bufferAfterMin}
                aria-describedby={`${idPrefix}-after-hint`}
              />
              <span className="nv-field__hint" id={`${idPrefix}-after-hint`}>
                Buffers keep the next booking away without showing up as busy time.
              </span>
            </div>
          </div>

          <fieldset style={{ border: 0, padding: 0, margin: '0 0 var(--sp-4)' }}>
            <legend className="nv-field__label" style={{ padding: 0 }}>
              Who can do it
            </legend>
            {staff.length === 0 ? (
              <p className="nv-small nv-muted">Add a staff member first.</p>
            ) : (
              staff.map((member) => (
                <label className="nv-switch" key={member.id}>
                  <input
                    type="checkbox"
                    name="staffIds"
                    value={member.id}
                    defaultChecked={draft.staffIds.includes(member.id)}
                  />
                  <span className="nv-switch__text">
                    <span>{member.name}</span>
                  </span>
                </label>
              ))
            )}
          </fieldset>

          <label className="nv-switch">
            <input type="checkbox" name="isActive" defaultChecked={draft.isActive} />
            <span className="nv-switch__text">
              <span>Offer this service</span>
              <span className="nv-field__hint">
                Turn it off and Nova stops mentioning it, without losing the history.
              </span>
            </span>
          </label>
        </div>
      </div>

      <button className="nv-btn nv-btn--primary" type="submit" disabled={pending}>
        {pending ? 'Saving…' : submitLabel}
      </button>
    </form>
  )
}
