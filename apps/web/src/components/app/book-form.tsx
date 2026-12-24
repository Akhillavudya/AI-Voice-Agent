'use client'

/**
 * Adding an appointment by hand — the walk-in, or the regular who texted the owner
 * directly. It goes through the same hold-then-book path the agent uses, so a walk-in
 * typed in at the desk cannot land on top of a slot Nova has just offered a caller.
 *
 * `useActionState` rather than a redirect: the owner is looking at a calendar and
 * should stay on it, with the result stated in place.
 */

import { useActionState } from 'react'
import type { ActionResult } from '@/lib/business'
import { money, minutes } from '@/lib/format'

interface Service {
  readonly id: string
  readonly name: string
  readonly durationMin: number
  readonly priceMinor: number
}

interface Staff {
  readonly id: string
  readonly name: string
}

export function BookForm({
  businessSlug,
  services,
  staff,
  defaultDate,
  action,
}: {
  businessSlug: string
  services: readonly Service[]
  staff: readonly Staff[]
  defaultDate: string
  action: (formData: FormData) => Promise<ActionResult>
}) {
  const [state, submit, pending] = useActionState<ActionResult | null, FormData>(
    async (_previous, formData) => action(formData),
    null,
  )

  return (
    <section className="nv-card">
      <header className="nv-card__head">
        <h2 className="nv-card__title">Add an appointment</h2>
        <span className="nv-small nv-muted">For walk-ins and calls you took yourself</span>
      </header>

      <form className="nv-card__body" action={submit}>
        <input type="hidden" name="businessSlug" value={businessSlug} />

        {state === null ? null : (
          <div
            className={`nv-alert ${state.ok ? 'nv-alert--ok' : 'nv-alert--error'}`}
            role={state.ok ? 'status' : 'alert'}
          >
            <div>{state.ok ? (state.message ?? 'Booked.') : state.message}</div>
          </div>
        )}

        <div className="nv-cols nv-cols--2">
          <div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="book-name">
                Customer name
              </label>
              <input
                className="nv-input"
                id="book-name"
                name="customerName"
                required
                maxLength={120}
                autoComplete="name"
              />
            </div>

            <div className="nv-field">
              <label className="nv-field__label" htmlFor="book-phone">
                Phone number
              </label>
              <input
                className="nv-input"
                id="book-phone"
                name="customerPhone"
                required
                inputMode="tel"
                autoComplete="tel"
                placeholder="98765 43210"
                aria-describedby="book-phone-hint"
              />
              <span className="nv-field__hint" id="book-phone-hint">
                Indian mobiles can be typed without +91.
              </span>
            </div>

            <div className="nv-field">
              <label className="nv-field__label" htmlFor="book-notes">
                Notes
              </label>
              <input className="nv-input" id="book-notes" name="notes" maxLength={500} />
            </div>
          </div>

          <div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="book-service">
                Service
              </label>
              <select className="nv-select" id="book-service" name="serviceId" required>
                {services.map((service) => (
                  <option value={service.id} key={service.id}>
                    {service.name} · {minutes(service.durationMin)} ·{' '}
                    {service.priceMinor === 0 ? 'Free' : money(service.priceMinor)}
                  </option>
                ))}
              </select>
            </div>

            <div className="nv-field">
              <label className="nv-field__label" htmlFor="book-staff">
                With
              </label>
              <select className="nv-select" id="book-staff" name="staffId" required>
                {staff.map((member) => (
                  <option value={member.id} key={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="nv-cols nv-cols--2">
              <div className="nv-field">
                <label className="nv-field__label" htmlFor="book-date">
                  Date
                </label>
                <input
                  className="nv-input"
                  id="book-date"
                  name="date"
                  type="date"
                  defaultValue={defaultDate}
                  required
                />
              </div>
              <div className="nv-field">
                <label className="nv-field__label" htmlFor="book-time">
                  Start
                </label>
                <input
                  className="nv-input"
                  id="book-time"
                  name="time"
                  type="time"
                  step={900}
                  required
                />
              </div>
            </div>
          </div>
        </div>

        <button className="nv-btn nv-btn--primary" type="submit" disabled={pending}>
          {pending ? 'Booking…' : 'Book it'}
        </button>
      </form>
    </section>
  )
}
