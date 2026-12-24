'use client'

/**
 * Booking someone out. Defaults to a whole day, because that is what "I'm off on
 * Tuesday" means, and the times are there for the half-day case.
 */

import { useActionState } from 'react'
import type { ActionResult } from '@/lib/business'

export function TimeOffForm({
  businessSlug,
  staffId,
  action,
}: {
  businessSlug: string
  staffId: string
  action: (formData: FormData) => Promise<ActionResult>
}) {
  const [state, submit, pending] = useActionState<ActionResult | null, FormData>(
    async (_previous, formData) => action(formData),
    null,
  )

  return (
    <form action={submit}>
      <input type="hidden" name="businessSlug" value={businessSlug} />
      <input type="hidden" name="staffId" value={staffId} />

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
          <label className="nv-field__label" htmlFor="off-from">
            From
          </label>
          <input className="nv-input" id="off-from" name="fromDate" type="date" required />
        </div>
        <div className="nv-field">
          <label className="nv-field__label" htmlFor="off-from-time">
            Starting at
          </label>
          <input
            className="nv-input"
            id="off-from-time"
            name="fromTime"
            type="time"
            step={900}
            defaultValue="00:00"
          />
        </div>
        <div className="nv-field">
          <label className="nv-field__label" htmlFor="off-to">
            To
          </label>
          <input className="nv-input" id="off-to" name="toDate" type="date" required />
        </div>
        <div className="nv-field">
          <label className="nv-field__label" htmlFor="off-to-time">
            Ending at
          </label>
          <input
            className="nv-input"
            id="off-to-time"
            name="toTime"
            type="time"
            step={900}
            defaultValue="23:45"
          />
        </div>
      </div>

      <div className="nv-field">
        <label className="nv-field__label" htmlFor="off-reason">
          Reason
        </label>
        <input
          className="nv-input"
          id="off-reason"
          name="reason"
          maxLength={200}
          placeholder="Leave, training, wedding…"
          aria-describedby="off-reason-hint"
        />
        <span className="nv-field__hint" id="off-reason-hint">
          Only your team sees this. Nova never tells a caller why.
        </span>
      </div>

      <button className="nv-btn nv-btn--primary" type="submit" disabled={pending}>
        {pending ? 'Adding…' : 'Add time off'}
      </button>
    </form>
  )
}
