/**
 * The diary. Day view by staff member, week view by day, drag to reschedule.
 *
 * The server does every piece of timezone arithmetic and hands the client instants,
 * because "9:00" is only a time once you say whose 9:00 it is, and a browser in Dubai
 * looking at a salon in Guwahati must see the salon's morning.
 *
 * Opening and closing hours drive the visible band. A gym that opens at 5:30am and a
 * clinic that opens at 9:30 should not both scroll through the same empty night.
 */

import Link from 'next/link'
import { withTenant } from '@nova/db'
import { EmptyState } from '@nova/ui'
import {
  addLocalDays,
  eachLocalDate,
  instantToWall,
  localDateOf,
  parseLocalTime,
  wallToInstant,
  weekdayOf,
  type LocalDate,
} from '@nova/core'
import { requireBusiness, canManage } from '@/lib/business'
import { PageHeader, AppointmentStatus, FilterChips } from '@/components/app/bits'
import { Calendar, type CalendarColumn, type CalendarEvent } from '@/components/app/calendar'
import { BookForm } from '@/components/app/book-form'
import {
  cancelAppointmentAction,
  createAppointmentAction,
  rescheduleAppointmentAction,
} from './actions'
import * as fmt from '@/lib/format'
import { WEEKDAY_SHORT } from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function one(value: string | string[] | undefined, fallback: string): string {
  if (Array.isArray(value)) return value[0] ?? fallback
  return value ?? fallback
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Monday of the week containing `date`. Indian weeks run Monday to Sunday. */
function mondayOf(date: LocalDate): LocalDate {
  const weekday = weekdayOf(date)
  return addLocalDays(date, weekday === 0 ? -6 : -(weekday - 1))
}

export default async function AppointmentsPage({ params, searchParams }: PageProps) {
  const { businessSlug } = await params
  const query = await searchParams
  const context = await requireBusiness(businessSlug)
  const tz = context.timeZone
  const now = new Date()
  const today = localDateOf(tz, now.getTime())

  const view = one(query['view'], 'day') === 'week' ? 'week' : 'day'
  const requested = one(query['on'], today)
  const anchor: LocalDate = DATE_RE.test(requested) ? requested : today

  const days: LocalDate[] =
    view === 'week' ? eachLocalDate(mondayOf(anchor), addLocalDays(mondayOf(anchor), 6)) : [anchor]

  const first = days[0] ?? anchor
  const last = days[days.length - 1] ?? anchor
  const rangeStart = wallToInstant(tz, first, '00:00')
  const rangeEnd = wallToInstant(tz, addLocalDays(last, 1), '00:00')

  const { appointments, staff, services, hours } = await withTenant(
    context.businessId,
    async (tx) => {
      const [appointments, staff, services, hours] = await Promise.all([
        tx.appointment.findMany({
          where: { startsAt: { gte: rangeStart, lt: rangeEnd } },
          orderBy: { startsAt: 'asc' },
          select: {
            id: true,
            startsAt: true,
            endsAt: true,
            status: true,
            source: true,
            notes: true,
            customer: { select: { id: true, name: true, phone: true } },
            service: { select: { name: true, durationMin: true } },
            staff: { select: { id: true, name: true, color: true } },
          },
        }),
        tx.staff.findMany({
          where: { isActive: true, deletedAt: null },
          orderBy: { name: 'asc' },
          select: { id: true, name: true, color: true },
        }),
        tx.service.findMany({
          where: { isActive: true, deletedAt: null },
          orderBy: { sortOrder: 'asc' },
          select: { id: true, name: true, durationMin: true, priceMinor: true },
        }),
        tx.businessHours.findMany({
          where: { isClosed: false },
          select: { weekday: true, opensAt: true, closesAt: true },
        }),
      ])
      return { appointments, staff, services, hours }
    },
  )

  // The visible band: the earliest open and latest close across the days on screen,
  // widened to whole hours and to whatever an appointment actually occupies.
  const visibleWeekdays = new Set<number>(days.map((day) => weekdayOf(day)))
  const relevantHours = hours.filter((row) => visibleWeekdays.has(row.weekday))
  const opensMinutes = relevantHours.map((row) => parseLocalTime(fmt.timeOfDay(row.opensAt)))
  const closesMinutes = relevantHours.map((row) => parseLocalTime(fmt.timeOfDay(row.closesAt)))

  const eventStarts = appointments.map((a) =>
    parseLocalTime(instantToWall(tz, a.startsAt.getTime()).time.slice(0, 5)),
  )
  const eventEnds = appointments.map((a) =>
    parseLocalTime(instantToWall(tz, a.endsAt.getTime()).time.slice(0, 5)),
  )

  const openHour = Math.max(
    0,
    Math.floor(Math.min(...[...opensMinutes, ...eventStarts, 9 * 60]) / 60),
  )
  const closeHour = Math.min(
    24,
    Math.ceil(Math.max(...[...closesMinutes, ...eventEnds, 18 * 60]) / 60),
  )

  const dayStartMs = new Map(days.map((day) => [day, wallToInstant(tz, day, '00:00').getTime()]))

  const columns: CalendarColumn[] =
    view === 'week'
      ? days.map((day) => ({
          key: day,
          label: WEEKDAY_SHORT[weekdayOf(day)] ?? day,
          sublabel: String(Number(day.slice(8))),
          isToday: day === today,
          dayStartMs: dayStartMs.get(day) ?? rangeStart.getTime(),
        }))
      : staff.map((member) => ({
          key: member.id,
          label: member.name,
          staffId: member.id,
          colour: member.color,
          isToday: anchor === today,
          dayStartMs: dayStartMs.get(anchor) ?? rangeStart.getTime(),
        }))

  const events: CalendarEvent[] = appointments.map((appointment) => {
    const localDate = localDateOf(tz, appointment.startsAt.getTime())
    const startMin = parseLocalTime(
      instantToWall(tz, appointment.startsAt.getTime()).time.slice(0, 5),
    )
    const durationMin = Math.max(
      15,
      Math.round((appointment.endsAt.getTime() - appointment.startsAt.getTime()) / 60_000),
    )
    return {
      id: appointment.id,
      columnKey: view === 'week' ? localDate : appointment.staff.id,
      staffId: appointment.staff.id,
      staffName: appointment.staff.name,
      colour: appointment.staff.color,
      title: appointment.customer.name ?? fmt.phone(appointment.customer.phone),
      service: appointment.service.name,
      status: appointment.status,
      startMin,
      durationMin,
      timeLabel: fmt.time(tz, appointment.startsAt),
    }
  })

  const prev = view === 'week' ? addLocalDays(anchor, -7) : addLocalDays(anchor, -1)
  const next = view === 'week' ? addLocalDays(anchor, 7) : addLocalDays(anchor, 1)
  const base = `/app/${context.slug}/appointments`
  const linkTo = (patch: { view?: string; on?: string }): string =>
    `${base}?view=${patch.view ?? view}&on=${patch.on ?? anchor}`

  const heading =
    view === 'week'
      ? `Week of ${fmt.dayLong(tz, wallToInstant(tz, first, '12:00'))}`
      : fmt.dayLong(tz, wallToInstant(tz, anchor, '12:00'))

  const manage = canManage(context.role)

  return (
    <div className="nv-page">
      <PageHeader
        title="Appointments"
        description={heading}
        actions={
          <>
            <Link className="nv-btn nv-btn--sm" href={linkTo({ on: prev })} rel="prev">
              ← {view === 'week' ? 'Previous week' : 'Previous day'}
            </Link>
            <Link className="nv-btn nv-btn--sm" href={linkTo({ on: today })}>
              Today
            </Link>
            <Link className="nv-btn nv-btn--sm" href={linkTo({ on: next })} rel="next">
              {view === 'week' ? 'Next week' : 'Next day'} →
            </Link>
          </>
        }
      />

      <div className="nv-filters">
        <FilterChips
          options={[
            { value: 'day', label: 'Day' },
            { value: 'week', label: 'Week' },
          ]}
          current={view}
          hrefFor={(value) => linkTo({ view: value })}
          label="Calendar view"
        />
        <form action={base} className="nv-inline">
          <input type="hidden" name="view" value={view} />
          <label className="nv-visually-hidden" htmlFor="jump-to">
            Jump to a date
          </label>
          <input className="nv-input" id="jump-to" name="on" type="date" defaultValue={anchor} />
          <button className="nv-btn" type="submit">
            Go
          </button>
        </form>
      </div>

      {staff.length === 0 ? (
        <section className="nv-card">
          <EmptyState
            title="No staff yet"
            body="A calendar needs someone to book with. Add the people who do the work and their weekly hours, and appointments can start landing here."
            action={
              <Link className="nv-btn nv-btn--primary" href={`/app/${context.slug}/staff`}>
                Add a staff member
              </Link>
            }
          />
        </section>
      ) : (
        <section className="nv-card">
          <div className="nv-card__body">
            <Calendar
              businessSlug={context.slug}
              columns={columns}
              events={events}
              staff={staff.map((member) => ({ id: member.id, name: member.name }))}
              openHour={openHour}
              closeHour={closeHour}
              view={view}
              reschedule={rescheduleAppointmentAction}
              cancel={cancelAppointmentAction}
            />
          </div>
        </section>
      )}

      <section className="nv-card">
        <header className="nv-card__head">
          <h2 className="nv-card__title">
            {view === 'week' ? 'Everything this week' : "Everything today"}
          </h2>
          <span className="nv-small nv-muted">{appointments.length} appointments</span>
        </header>

        {appointments.length === 0 ? (
          <EmptyState
            title={view === 'week' ? 'Nothing booked this week' : 'Nothing booked for this day'}
            body="When Nova books an appointment it appears here the moment the call ends. You can also add one yourself below."
          />
        ) : (
          <div className="nv-tablewrap">
            <table className="nv-table">
              <caption className="nv-visually-hidden">Appointments in view</caption>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Service</th>
                  <th scope="col">With</th>
                  <th scope="col">Booked by</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {appointments.map((appointment) => (
                  <tr key={appointment.id}>
                    <td className="nv-num">
                      {view === 'week' ? `${fmt.day(tz, appointment.startsAt)}, ` : ''}
                      {fmt.time(tz, appointment.startsAt)}
                    </td>
                    <td>
                      <Link
                        className="nv-table__link"
                        href={`/app/${context.slug}/customers/${appointment.customer.id}`}
                      >
                        {appointment.customer.name ?? fmt.phone(appointment.customer.phone)}
                      </Link>
                    </td>
                    <td>{appointment.service.name}</td>
                    <td>
                      <span className="nv-row">
                        <span
                          className="nv-dot"
                          style={{ background: appointment.staff.color }}
                          aria-hidden="true"
                        />
                        {appointment.staff.name}
                      </span>
                    </td>
                    <td className="nv-table__sub">
                      {appointment.source === 'ai_call' ? 'Nova' : fmt.humanise(appointment.source)}
                    </td>
                    <td>
                      <AppointmentStatus status={appointment.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {manage && staff.length > 0 && services.length > 0 ? (
        <BookForm
          businessSlug={context.slug}
          services={services}
          staff={staff.map((member) => ({ id: member.id, name: member.name }))}
          defaultDate={anchor}
          action={createAppointmentAction}
        />
      ) : null}
    </div>
  )
}
