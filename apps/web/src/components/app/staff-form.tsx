'use client'

/**
 * Staff details and the weekly schedule editor.
 *
 * The schedule is one form for the whole week rather than seven little ones, because
 * an owner setting hours does it in one sitting and seven separate saves is seven
 * chances for half of it to be wrong.
 */

import { useActionState, useState } from 'react'
import type { ActionResult } from '@/lib/business'
import { WEEKDAY_NAMES } from '@/lib/format'

export interface StaffDraft {
  readonly id?: string
  readonly name: string
  readonly email: string
  readonly phone: string
  readonly color: string
  readonly isActive: boolean
}

export function StaffForm({
  businessSlug,
  draft,
  action,
  submitLabel,
  idPrefix,
}: {
  businessSlug: string
  draft: StaffDraft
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
      {draft.id === undefined ? null : <input type="hidden" name="staffId" value={draft.id} />}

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
              aria-describedby={`${idPrefix}-name-hint`}
            />
            <span className="nv-field__hint" id={`${idPrefix}-name-hint`}>
              Callers ask for people by name, so use the one they would say.
            </span>
          </div>

          <div className="nv-field">
            <label className="nv-field__label" htmlFor={`${idPrefix}-phone`}>
              Phone
            </label>
            <input
              className="nv-input"
              id={`${idPrefix}-phone`}
              name="phone"
              defaultValue={draft.phone}
              inputMode="tel"
              maxLength={20}
            />
          </div>
        </div>

        <div>
          <div className="nv-field">
            <label className="nv-field__label" htmlFor={`${idPrefix}-email`}>
              Email
            </label>
            <input
              className="nv-input"
              id={`${idPrefix}-email`}
              name="email"
              type="email"
              defaultValue={draft.email}
              maxLength={160}
            />
          </div>

          <div className="nv-field">
            <label className="nv-field__label" htmlFor={`${idPrefix}-color`}>
              Calendar colour
            </label>
            <input
              className="nv-input"
              id={`${idPrefix}-color`}
              name="color"
              type="color"
              defaultValue={draft.color}
              style={{ maxWidth: '6rem', padding: 4 }}
            />
          </div>

          <label className="nv-switch">
            <input type="checkbox" name="isActive" defaultChecked={draft.isActive} />
            <span className="nv-switch__text">
              <span>Currently working</span>
              <span className="nv-field__hint">
                Turn off while someone is on long leave. Nova stops offering their time.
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

export interface ScheduleRow {
  readonly weekday: number
  readonly startsAt: string
  readonly endsAt: string
}

export function ScheduleEditor({
  businessSlug,
  staffId,
  rows,
  businessHours,
  action,
}: {
  businessSlug: string
  staffId: string
  rows: readonly ScheduleRow[]
  /** Shown as the fallback so an owner can see what "leave it empty" means. */
  businessHours: readonly { readonly weekday: number; readonly label: string }[]
  action: (formData: FormData) => Promise<ActionResult>
}) {
  const initial = new Map(rows.map((row) => [row.weekday, row]))
  const [open, setOpen] = useState<Record<number, boolean>>(() =>
    Object.fromEntries(WEEKDAY_NAMES.map((_, weekday) => [weekday, initial.has(weekday)])),
  )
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

      <div className="nv-hours">
        {WEEKDAY_NAMES.map((name, weekday) => {
          const row = initial.get(weekday)
          const fallback = businessHours.find((entry) => entry.weekday === weekday)
          return (
            <div className="nv-hours__row" key={name}>
              <label className="nv-switch" style={{ padding: 0 }}>
                <input
                  type="checkbox"
                  name={`open-${weekday}`}
                  checked={open[weekday] ?? false}
                  onChange={(event) =>
                    setOpen((current) => ({ ...current, [weekday]: event.target.checked }))
                  }
                />
                <span className="nv-switch__text">
                  <span>{name}</span>
                </span>
              </label>

              {open[weekday] === true ? (
                <div className="nv-inline">
                  <label className="nv-visually-hidden" htmlFor={`start-${weekday}`}>
                    {name} start
                  </label>
                  <input
                    className="nv-input"
                    id={`start-${weekday}`}
                    name={`start-${weekday}`}
                    type="time"
                    step={900}
                    defaultValue={row?.startsAt ?? '10:00'}
                    required
                  />
                  <span aria-hidden="true">to</span>
                  <label className="nv-visually-hidden" htmlFor={`end-${weekday}`}>
                    {name} finish
                  </label>
                  <input
                    className="nv-input"
                    id={`end-${weekday}`}
                    name={`end-${weekday}`}
                    type="time"
                    step={900}
                    defaultValue={row?.endsAt ?? '19:00'}
                    required
                  />
                </div>
              ) : (
                <span className="nv-small nv-muted">
                  {fallback === undefined ? 'Not working' : `Not working · you are ${fallback.label}`}
                </span>
              )}
              <span />
            </div>
          )
        })}
      </div>

      <p className="nv-small nv-muted" style={{ margin: 'var(--sp-3) 0' }}>
        Leave every day unticked and this person is available whenever the business is
        open. A staff schedule only ever narrows your opening hours — it never extends
        them.
      </p>

      <button className="nv-btn nv-btn--primary" type="submit" disabled={pending}>
        {pending ? 'Saving…' : 'Save weekly hours'}
      </button>
    </form>
  )
}
