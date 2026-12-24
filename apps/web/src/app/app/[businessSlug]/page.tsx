/**
 * The overview. What happened today, what is coming, and whether anything needs the
 * owner's attention right now.
 *
 * Order is deliberate: warnings first (a tripped spend cap means the phone is not
 * being answered by the AI at all), then today's numbers, then today's diary, then
 * the calls. Charts come after the lists because an owner opening this at 11am wants
 * "what is next" before "how was last week".
 */

import Link from 'next/link'
import { withTenant } from '@nova/db'
import { BarSeries, ChartFrame, EmptyState, StatTile } from '@nova/ui'
import { addLocalDays, localDateOf, wallToInstant } from '@nova/core'
import { requireBusiness } from '@/lib/business'
import { PageHeader, AppointmentStatus, CallOutcome } from '@/components/app/bits'
import { kpis, lastDays, rangeOf, series, delta } from '@/lib/metrics'
import { planOr } from '@/lib/plans'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string }>
}

export default async function OverviewPage({ params }: PageProps) {
  const { businessSlug } = await params
  const context = await requireBusiness(businessSlug)
  const tz = context.timeZone
  const now = new Date()
  const today = localDateOf(tz, now.getTime())

  const todayRange = rangeOf(tz, today, today)
  const yesterdayRange = rangeOf(tz, addLocalDays(today, -1), addLocalDays(today, -1))
  const fortnight = lastDays(tz, 14, now)

  const [todayKpis, yesterdayKpis, buckets, board] = await Promise.all([
    kpis(context.businessId, todayRange),
    kpis(context.businessId, yesterdayRange),
    series(context.businessId, tz, fortnight, 'day'),
    withTenant(context.businessId, async (tx) => {
      const dayStart = wallToInstant(tz, today, '00:00')
      const dayEnd = wallToInstant(tz, addLocalDays(today, 1), '00:00')

      const [appointments, calls, spendGuard, subscription, monthMinutes] = await Promise.all([
        tx.appointment.findMany({
          where: { startsAt: { gte: dayStart, lt: dayEnd } },
          orderBy: { startsAt: 'asc' },
          take: 8,
          select: {
            id: true,
            startsAt: true,
            status: true,
            customer: { select: { name: true, phone: true } },
            service: { select: { name: true } },
            staff: { select: { name: true, color: true } },
          },
        }),
        tx.call.findMany({
          orderBy: { startedAt: 'desc' },
          take: 8,
          select: {
            id: true,
            startedAt: true,
            fromNumber: true,
            durationSec: true,
            state: true,
            summary: true,
            primaryIntent: true,
            transferred: true,
            resolvedByAi: true,
            answeredAt: true,
          },
        }),
        tx.spendGuard.findUnique({ where: { businessId: context.businessId } }),
        tx.subscription.findFirst({
          where: { status: { in: ['trialing', 'active', 'past_due'] } },
          orderBy: { createdAt: 'desc' },
        }),
        tx.usageRecord.aggregate({
          _sum: { value: true },
          where: {
            metric: 'minutes',
            periodStart: { gte: new Date(`${today.slice(0, 7)}-01T00:00:00Z`) },
          },
        }),
      ])

      return { appointments, calls, spendGuard, subscription, monthMinutes }
    }),
  ])

  const plan = planOr(board.subscription?.plan)
  const includedMinutes = board.subscription?.includedMinutes ?? plan.includedMinutes
  const minutesUsed = Number(board.monthMinutes._sum.value ?? 0)
  const usedFraction = includedMinutes === 0 ? 0 : minutesUsed / includedMinutes

  const callDelta = delta(todayKpis.calls, yesterdayKpis.calls)
  const bookingDelta = delta(todayKpis.bookings, yesterdayKpis.bookings)

  const chartSeries = [
    { label: 'Calls', values: buckets.map((b) => b.calls) },
    { label: 'Bookings', values: buckets.map((b) => b.bookings) },
    { label: 'Leads', values: buckets.map((b) => b.leads) },
  ]

  return (
    <div className="nv-page">
      <PageHeader
        title={`Good ${greetingFor(tz, now)}`}
        description={`${fmt.dayLong(tz, now)} · ${context.name}`}
        actions={
          <>
            <Link className="nv-btn" href={`/app/${context.slug}/calls`}>
              All calls
            </Link>
            <Link className="nv-btn nv-btn--primary" href={`/app/${context.slug}/appointments`}>
              Open the diary
            </Link>
          </>
        }
      />

      {board.spendGuard?.isTripped === true ? (
        <div className="nv-alert nv-alert--error" role="alert">
          <div>
            <strong style={{ display: 'block' }}>Nova is not answering calls right now.</strong>
            Today&rsquo;s spend cap was reached at{' '}
            {board.spendGuard.trippedAt === null
              ? 'an earlier point today'
              : fmt.time(tz, board.spendGuard.trippedAt)}
            . Callers are being forwarded to your escalation number.{' '}
            <Link href={`/app/${context.slug}/billing`}>Raise the cap</Link> to switch it back on.
          </div>
        </div>
      ) : null}

      {context.status === 'onboarding' ? (
        <div className="nv-alert nv-alert--warn">
          <div>
            <strong style={{ display: 'block' }}>Setup is not finished.</strong>
            Nova will not answer a real call until you have a service, a staff member and a
            phone number. <Link href="/onboarding/1">Pick up where you left off</Link>.
          </div>
        </div>
      ) : null}

      <section aria-label="Today at a glance">
        <div className="nv-tiles">
          <StatTile
            label="Calls today"
            value={fmt.number(todayKpis.calls)}
            {...(callDelta === null
              ? { hint: 'No calls yesterday to compare' }
              : {
                  delta: {
                    text: `${callDelta >= 0 ? '+' : ''}${fmt.percent(callDelta)} vs yesterday`,
                    dir: callDelta > 0 ? 'up' : callDelta < 0 ? 'down' : 'flat',
                  },
                })}
          />
          <StatTile
            label="Booked by Nova"
            value={fmt.number(todayKpis.bookings)}
            {...(bookingDelta === null
              ? { hint: `${fmt.money(todayKpis.bookedValueMinor)} at list price` }
              : {
                  delta: {
                    text: `${bookingDelta >= 0 ? '+' : ''}${fmt.percent(bookingDelta)} vs yesterday`,
                    dir: bookingDelta > 0 ? 'up' : bookingDelta < 0 ? 'down' : 'flat',
                  },
                })}
          />
          <StatTile
            label="Leads captured"
            value={fmt.number(todayKpis.leads)}
            hint="Callers who did not book"
          />
          <StatTile
            label="Minutes this month"
            value={fmt.number(Math.round(minutesUsed))}
            unit={`of ${fmt.number(includedMinutes)}`}
            hint={
              usedFraction >= 1
                ? `${fmt.number(Math.ceil(minutesUsed - includedMinutes))} min into overage`
                : `${fmt.percent(usedFraction)} of the ${plan.name} bundle`
            }
          />
        </div>
      </section>

      <div className="nv-cols nv-cols--21">
        <section className="nv-card" aria-labelledby="today-diary">
          <header className="nv-card__head">
            <h2 className="nv-card__title" id="today-diary">
              Today&rsquo;s diary
            </h2>
            <Link className="nv-btn nv-btn--sm" href={`/app/${context.slug}/appointments`}>
              Open calendar
            </Link>
          </header>

          {board.appointments.length === 0 ? (
            <EmptyState
              title="Nothing booked for today"
              body="When Nova books an appointment it lands here, and on the calendar, the moment the call ends."
              action={
                <Link className="nv-btn" href={`/app/${context.slug}/appointments`}>
                  Add one yourself
                </Link>
              }
            />
          ) : (
            <div className="nv-tablewrap">
              <table className="nv-table">
                <caption className="nv-visually-hidden">Appointments today</caption>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Customer</th>
                    <th scope="col">Service</th>
                    <th scope="col">With</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {board.appointments.map((appointment) => (
                    <tr key={appointment.id}>
                      <td className="nv-num">{fmt.time(tz, appointment.startsAt)}</td>
                      <td>
                        <Link
                          className="nv-table__link"
                          href={`/app/${context.slug}/appointments?on=${fmt.isoDate(tz, appointment.startsAt)}`}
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

        <section className="nv-card" aria-labelledby="recent-calls">
          <header className="nv-card__head">
            <h2 className="nv-card__title" id="recent-calls">
              Latest calls
            </h2>
            <Link className="nv-btn nv-btn--sm" href={`/app/${context.slug}/calls`}>
              All calls
            </Link>
          </header>

          {board.calls.length === 0 ? (
            <EmptyState
              title="No calls yet"
              body="Point your number at Nova, or open the receptionist page and type at the agent to see how a call looks here."
              action={
                <Link className="nv-btn" href={`/app/${context.slug}/receptionist`}>
                  Test the receptionist
                </Link>
              }
            />
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {board.calls.map((call) => (
                <li key={call.id}>
                  <Link className="nv-cardrow" href={`/app/${context.slug}/calls/${call.id}`}>
                    <span className="nv-cardrow__top">
                      <strong>{fmt.phone(call.fromNumber)}</strong>
                      <CallOutcome
                        transferred={call.transferred}
                        resolvedByAi={call.resolvedByAi}
                        answeredAt={call.answeredAt}
                        state={call.state}
                      />
                    </span>
                    {call.summary === null ? null : (
                      <span className="nv-muted">{fmt.truncate(call.summary, 90)}</span>
                    )}
                    <span className="nv-cardrow__meta">
                      <span>{fmt.relativeDateTime(tz, call.startedAt, now)}</span>
                      <span>{fmt.clock(call.durationSec)}</span>
                      {call.primaryIntent === null ? null : (
                        <span>{fmt.humanise(call.primaryIntent)}</span>
                      )}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="nv-card">
        <div className="nv-card__body">
          {todayKpis.calls === 0 && buckets.every((b) => b.calls === 0) ? (
            <EmptyState
              title="No call history yet"
              body="Once calls start arriving, this chart shows two weeks of calls, bookings and leads side by side."
            />
          ) : (
            <ChartFrame
              title="The last fortnight"
              caption="Calls answered, appointments booked and leads captured, by day."
              series={chartSeries}
              labels={buckets.map((b) => b.label)}
            >
              <BarSeries labels={buckets.map((b) => b.label)} series={chartSeries} />
            </ChartFrame>
          )}
        </div>
      </section>
    </div>
  )
}

function greetingFor(timeZone: string, now: Date): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hour12: false }).format(now),
  )
  if (hour < 12) return 'morning'
  if (hour < 17) return 'afternoon'
  return 'evening'
}
