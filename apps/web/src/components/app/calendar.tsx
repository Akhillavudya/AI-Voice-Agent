'use client'

/**
 * The appointments calendar: a day view by staff member and a week view by day, with
 * drag-to-reschedule.
 *
 * Two decisions worth stating.
 *
 * Columns change meaning with the view. In the day view a column is a staff member, so
 * dragging sideways reassigns the appointment as well as moving it — which is what a
 * salon actually does at 10am when someone calls in sick. In the week view a column is
 * a day and the staff member travels with the appointment.
 *
 * Drag is an enhancement, never the only way. Every event is also a button that opens
 * an edit panel with real date, time and staff inputs, so the whole screen works from
 * a keyboard and on a touch screen where dragging a 40-pixel block is unpleasant. The
 * panel is the accessible path and the drag is the fast one.
 *
 * Timezone: the server passes each column's midnight as an epoch, so the client only
 * ever adds minutes to an instant it was given. No timezone maths happens here, which
 * is the only way this stays correct for a business that is not in the server's zone.
 */

import { useState, useTransition, type DragEvent } from 'react'
import type { ActionResult } from '@/lib/business'

const HOUR_PX = 48
const SNAP_MIN = 15

export interface CalendarColumn {
  /** `YYYY-MM-DD` for a week view; the staff id for a day view. */
  readonly key: string
  readonly label: string
  readonly sublabel?: string
  readonly isToday?: boolean
  /** Epoch ms of local midnight for the day this column shows. */
  readonly dayStartMs: number
  /** Set on a day view, where a column is a person. */
  readonly staffId?: string
  readonly colour?: string
}

export interface CalendarEvent {
  readonly id: string
  readonly columnKey: string
  readonly staffId: string
  readonly staffName: string
  readonly colour: string
  readonly title: string
  readonly service: string
  readonly status: string
  /** Minutes from local midnight. */
  readonly startMin: number
  readonly durationMin: number
  readonly timeLabel: string
}

export interface CalendarStaff {
  readonly id: string
  readonly name: string
}

interface Props {
  readonly businessSlug: string
  readonly columns: readonly CalendarColumn[]
  readonly events: readonly CalendarEvent[]
  readonly staff: readonly CalendarStaff[]
  readonly openHour: number
  readonly closeHour: number
  readonly view: 'day' | 'week'
  readonly reschedule: (formData: FormData) => Promise<ActionResult>
  readonly cancel: (formData: FormData) => Promise<ActionResult>
}

function clockOf(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function isoLocalDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10)
}

export function Calendar({
  businessSlug,
  columns,
  events,
  staff,
  openHour,
  closeHour,
  view,
  reschedule,
  cancel,
}: Props) {
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [selected, setSelected] = useState<CalendarEvent | null>(null)
  const [notice, setNotice] = useState<ActionResult | null>(null)
  const [pending, startTransition] = useTransition()

  const hours = Array.from({ length: Math.max(1, closeHour - openHour) }, (_, i) => openHour + i)
  const bodyHeight = hours.length * HOUR_PX

  const submitMove = (
    appointmentId: string,
    startsAt: Date,
    staffId: string,
  ): void => {
    const formData = new FormData()
    formData.set('businessSlug', businessSlug)
    formData.set('appointmentId', appointmentId)
    formData.set('startsAt', startsAt.toISOString())
    formData.set('staffId', staffId)

    startTransition(async () => {
      setNotice(await reschedule(formData))
    })
  }

  const onDrop = (column: CalendarColumn) => (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setOver(null)
    const appointmentId = event.dataTransfer.getData('text/nova-appointment')
    const grabbedAtMin = Number(event.dataTransfer.getData('text/nova-grab') || '0')
    if (appointmentId.length === 0) return

    const moved = events.find((candidate) => candidate.id === appointmentId)
    if (moved === undefined) return

    const rect = event.currentTarget.getBoundingClientRect()
    const offsetMin = ((event.clientY - rect.top) / HOUR_PX) * 60
    const rawMin = openHour * 60 + offsetMin - grabbedAtMin
    const snapped = Math.round(rawMin / SNAP_MIN) * SNAP_MIN
    const clamped = Math.min(Math.max(snapped, openHour * 60), closeHour * 60 - moved.durationMin)

    const staffId = view === 'day' ? (column.staffId ?? moved.staffId) : moved.staffId
    const startsAt = new Date(column.dayStartMs + clamped * 60_000)

    if (startsAt.getTime() === column.dayStartMs + moved.startMin * 60_000 && staffId === moved.staffId) {
      return
    }

    submitMove(appointmentId, startsAt, staffId)
  }

  return (
    <div>
      {notice === null ? null : (
        <div
          className={`nv-alert ${notice.ok ? 'nv-alert--ok' : 'nv-alert--error'}`}
          role={notice.ok ? 'status' : 'alert'}
        >
          <div>{notice.ok ? (notice.message ?? 'Saved.') : notice.message}</div>
        </div>
      )}

      <div className="nv-scroll-x">
        <div style={{ minWidth: columns.length > 3 ? 720 : 420 }}>
          <div
            className="nv-cal__head"
            style={{ ['--cal-days' as string]: String(columns.length) }}
          >
            <div />
            {columns.map((column) => (
              <div
                className="nv-cal__day"
                key={column.key}
                {...(column.isToday === true ? { 'data-today': 'true' } : {})}
              >
                <b>{column.label}</b>
                {column.sublabel === undefined ? null : <span>{column.sublabel}</span>}
              </div>
            ))}
          </div>

          <div className="nv-cal" style={{ ['--cal-days' as string]: String(columns.length) }}>
            <div className="nv-cal__gutter">
              {hours.map((hour) => (
                <div className="nv-cal__hour" key={hour} style={{ height: HOUR_PX }}>
                  {clockOf(hour * 60)}
                </div>
              ))}
            </div>

            {columns.map((column) => (
              <div
                className="nv-cal__col"
                key={column.key}
                style={{ height: bodyHeight }}
                {...(over === column.key ? { 'data-dropping': 'true' } : {})}
                onDragOver={(event) => {
                  event.preventDefault()
                  setOver(column.key)
                }}
                onDragLeave={() => setOver((current) => (current === column.key ? null : current))}
                onDrop={onDrop(column)}
              >
                {hours.map((hour) => (
                  <div className="nv-cal__slot" key={hour} style={{ height: HOUR_PX }} />
                ))}

                {events
                  .filter((event) => event.columnKey === column.key)
                  .map((event) => {
                    const top = ((event.startMin - openHour * 60) / 60) * HOUR_PX
                    const height = Math.max((event.durationMin / 60) * HOUR_PX - 2, 18)
                    return (
                      <button
                        type="button"
                        className="nv-cal__event"
                        key={event.id}
                        data-status={event.status}
                        {...(dragging === event.id ? { 'data-dragging': 'true' } : {})}
                        style={{
                          top,
                          height,
                          ['--staff-colour' as string]: event.colour,
                        }}
                        draggable={event.status !== 'cancelled'}
                        onDragStart={(dragEvent) => {
                          const rect = dragEvent.currentTarget.getBoundingClientRect()
                          const grabbedAtMin =
                            ((dragEvent.clientY - rect.top) / HOUR_PX) * 60
                          dragEvent.dataTransfer.setData('text/nova-appointment', event.id)
                          dragEvent.dataTransfer.setData(
                            'text/nova-grab',
                            String(Math.round(grabbedAtMin)),
                          )
                          dragEvent.dataTransfer.effectAllowed = 'move'
                          setDragging(event.id)
                        }}
                        onDragEnd={() => setDragging(null)}
                        onClick={() => {
                          setNotice(null)
                          setSelected(event)
                        }}
                        aria-label={`${event.timeLabel}, ${event.title}, ${event.service}, with ${event.staffName}. Open to edit.`}
                      >
                        <b>{event.title}</b>
                        <span>
                          {event.timeLabel} · {event.service}
                        </span>
                      </button>
                    )
                  })}
              </div>
            ))}
          </div>
        </div>
      </div>

      {selected === null ? null : (
        <EditPanel
          businessSlug={businessSlug}
          event={selected}
          staff={staff}
          columns={columns}
          pending={pending}
          onClose={() => setSelected(null)}
          onMove={(startsAt, staffId) => {
            submitMove(selected.id, startsAt, staffId)
            setSelected(null)
          }}
          cancel={cancel}
          onNotice={(result) => {
            setNotice(result)
            setSelected(null)
          }}
        />
      )}
    </div>
  )
}

/**
 * The keyboard path. Real date, time and staff inputs, plus the cancel confirmation
 * that names the appointment rather than asking "are you sure".
 */
function EditPanel({
  businessSlug,
  event,
  staff,
  columns,
  pending,
  onClose,
  onMove,
  cancel,
  onNotice,
}: {
  businessSlug: string
  event: CalendarEvent
  staff: readonly CalendarStaff[]
  columns: readonly CalendarColumn[]
  pending: boolean
  onClose: () => void
  onMove: (startsAt: Date, staffId: string) => void
  cancel: (formData: FormData) => Promise<ActionResult>
  onNotice: (result: ActionResult) => void
}) {
  const column = columns.find((candidate) => candidate.key === event.columnKey) ?? columns[0]
  const [date, setDate] = useState(() =>
    column === undefined ? '' : isoLocalDate(column.dayStartMs + event.startMin * 60_000),
  )
  const [time, setTime] = useState(() => clockOf(event.startMin))
  const [staffId, setStaffId] = useState(event.staffId)
  const [confirming, setConfirming] = useState(false)

  const baseDayMs = column?.dayStartMs ?? 0
  const originalDate = isoLocalDate(baseDayMs)

  const apply = (): void => {
    // Rebuild the instant from the column's own midnight plus the offset the owner
    // typed, then shift whole days if they changed the date. Still no timezone maths.
    const [h = '0', m = '0'] = time.split(':')
    const minutes = Number(h) * 60 + Number(m)
    const dayShift =
      (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${originalDate}T00:00:00Z`)) || 0
    onMove(new Date(baseDayMs + dayShift + minutes * 60_000), staffId)
  }

  return (
    <div className="nv-card" style={{ marginTop: 'var(--sp-4)' }}>
      <header className="nv-card__head">
        <h3 className="nv-card__title">
          {event.title} · {event.service}
        </h3>
        <button type="button" className="nv-btn nv-btn--ghost nv-btn--sm" onClick={onClose}>
          Close
        </button>
      </header>

      <div className="nv-card__body">
        <div className="nv-cols nv-cols--2">
          <div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="edit-date">
                Date
              </label>
              <input
                className="nv-input"
                id="edit-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="edit-time">
                Start time
              </label>
              <input
                className="nv-input"
                id="edit-time"
                type="time"
                step={SNAP_MIN * 60}
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </div>
          </div>

          <div>
            <div className="nv-field">
              <label className="nv-field__label" htmlFor="edit-staff">
                With
              </label>
              <select
                className="nv-select"
                id="edit-staff"
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
              >
                {staff.map((member) => (
                  <option value={member.id} key={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </div>
            <p className="nv-small nv-muted">
              Moving this checks the diary again. If someone else has taken the new time,
              nothing changes and you are told.
            </p>
          </div>
        </div>

        <div className="nv-inline" style={{ marginTop: 'var(--sp-3)' }}>
          <button type="button" className="nv-btn nv-btn--primary" onClick={apply} disabled={pending}>
            {pending ? 'Moving…' : 'Move appointment'}
          </button>

          {confirming ? (
            <>
              <span className="nv-small">
                Cancel {event.title}&rsquo;s {event.service} at {event.timeLabel}?
              </span>
              <button
                type="button"
                className="nv-btn nv-btn--danger"
                disabled={pending}
                onClick={() => {
                  const formData = new FormData()
                  formData.set('businessSlug', businessSlug)
                  formData.set('appointmentId', event.id)
                  formData.set('reason', 'Cancelled from the dashboard')
                  void cancel(formData).then(onNotice)
                }}
              >
                Yes, cancel it
              </button>
              <button type="button" className="nv-btn" onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button
              type="button"
              className="nv-btn nv-btn--danger"
              onClick={() => setConfirming(true)}
            >
              Cancel appointment
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
