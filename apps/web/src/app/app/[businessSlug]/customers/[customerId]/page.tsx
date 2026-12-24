/**
 * One customer, and everything that has ever happened with them: calls, bookings and
 * leads on a single timeline rather than in three separate tables. When a regular
 * rings, the owner wants "what did we do last time", not a filing cabinet.
 */

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { withTenant } from '@nova/db'
import { Card, CardBody, CardHead, EmptyState, StatTile } from '@nova/ui'
import { requireBusiness, canManage } from '@/lib/business'
import { PageHeader, AppointmentStatus, CallOutcome, LeadStatusBadge } from '@/components/app/bits'
import { CustomerNotes } from '@/components/app/customer-notes'
import { saveCustomerAction } from '../actions'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string; customerId: string }>
}

type TimelineEntry =
  | { kind: 'call'; at: Date; id: string; node: React.ReactNode }
  | { kind: 'appointment'; at: Date; id: string; node: React.ReactNode }
  | { kind: 'lead'; at: Date; id: string; node: React.ReactNode }

export default async function CustomerPage({ params }: PageProps) {
  const { businessSlug, customerId } = await params
  const context = await requireBusiness(businessSlug)
  const tz = context.timeZone
  const now = new Date()

  const customer = await withTenant(context.businessId, async (tx) =>
    tx.customer.findUnique({
      where: { id: customerId },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        notes: true,
        tags: true,
        createdAt: true,
        erasedAt: true,
        consentRecording: true,
        appointments: {
          orderBy: { startsAt: 'desc' },
          take: 50,
          select: {
            id: true,
            startsAt: true,
            status: true,
            source: true,
            service: { select: { name: true, priceMinor: true } },
            staff: { select: { name: true } },
          },
        },
        calls: {
          orderBy: { startedAt: 'desc' },
          take: 50,
          select: {
            id: true,
            startedAt: true,
            durationSec: true,
            summary: true,
            state: true,
            transferred: true,
            resolvedByAi: true,
            answeredAt: true,
          },
        },
        leads: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: { id: true, createdAt: true, interest: true, status: true },
        },
      },
    }),
  )

  if (customer === null) notFound()

  const spend = customer.appointments
    .filter((appointment) => appointment.status === 'completed')
    .reduce((sum, appointment) => sum + appointment.service.priceMinor, 0)

  const upcoming = customer.appointments.filter(
    (appointment) =>
      appointment.startsAt > now &&
      appointment.status !== 'cancelled' &&
      appointment.status !== 'no_show',
  )

  const timeline: TimelineEntry[] = [
    ...customer.calls.map(
      (call): TimelineEntry => ({
        kind: 'call',
        at: call.startedAt,
        id: call.id,
        node: (
          <Link className="nv-cardrow" href={`/app/${context.slug}/calls/${call.id}`}>
            <span className="nv-cardrow__top">
              <strong>Called</strong>
              <CallOutcome
                transferred={call.transferred}
                resolvedByAi={call.resolvedByAi}
                answeredAt={call.answeredAt}
                state={call.state}
              />
            </span>
            {call.summary === null ? null : (
              <span className="nv-muted">{fmt.truncate(call.summary, 120)}</span>
            )}
            <span className="nv-cardrow__meta">
              <span>{fmt.relativeDateTime(tz, call.startedAt, now)}</span>
              <span>{fmt.clock(call.durationSec)}</span>
            </span>
          </Link>
        ),
      }),
    ),
    ...customer.appointments.map(
      (appointment): TimelineEntry => ({
        kind: 'appointment',
        at: appointment.startsAt,
        id: appointment.id,
        node: (
          <div className="nv-cardrow">
            <span className="nv-cardrow__top">
              <strong>{appointment.service.name}</strong>
              <AppointmentStatus status={appointment.status} />
            </span>
            <span className="nv-cardrow__meta">
              <span>{fmt.relativeDateTime(tz, appointment.startsAt, now)}</span>
              <span>with {appointment.staff.name}</span>
              <span>{fmt.money(appointment.service.priceMinor)}</span>
              <span>{appointment.source === 'ai_call' ? 'booked by Nova' : 'added by hand'}</span>
            </span>
          </div>
        ),
      }),
    ),
    ...customer.leads.map(
      (lead): TimelineEntry => ({
        kind: 'lead',
        at: lead.createdAt,
        id: lead.id,
        node: (
          <div className="nv-cardrow">
            <span className="nv-cardrow__top">
              <strong>Enquired about {lead.interest}</strong>
              <LeadStatusBadge status={lead.status} />
            </span>
            <span className="nv-cardrow__meta">
              <span>{fmt.relativeDateTime(tz, lead.createdAt, now)}</span>
            </span>
          </div>
        ),
      }),
    ),
  ].sort((a, b) => b.at.getTime() - a.at.getTime())

  return (
    <div className="nv-page">
      <PageHeader
        crumbs={[
          { href: `/app/${context.slug}/customers`, label: 'Customers' },
          { label: customer.name ?? fmt.phone(customer.phone) },
        ]}
        title={customer.name ?? 'Name not given'}
        description={`${fmt.phone(customer.phone)} · first heard from ${fmt.dayLong(tz, customer.createdAt)}`}
      />

      {customer.erasedAt !== null ? (
        <div className="nv-alert nv-alert--warn" role="status">
          <div>
            This customer&rsquo;s personal data was erased on{' '}
            {fmt.dayLong(tz, customer.erasedAt)} at their request. The appointment history
            is kept without the personal details.
          </div>
        </div>
      ) : null}

      <div className="nv-tiles">
        <StatTile label="Appointments" value={fmt.number(customer.appointments.length)} />
        <StatTile
          label="Completed spend"
          value={fmt.money(spend)}
          hint="At list price, completed only"
        />
        <StatTile label="Calls" value={fmt.number(customer.calls.length)} />
        <StatTile
          label="Next visit"
          value={upcoming[upcoming.length - 1] === undefined ? '—' : 'Booked'}
          hint={
            upcoming[upcoming.length - 1] === undefined
              ? 'Nothing in the diary'
              : fmt.relativeDateTime(tz, upcoming[upcoming.length - 1]!.startsAt, now)
          }
        />
      </div>

      <div className="nv-cols nv-cols--32">
        <Card>
          <CardHead title="History" />
          <CardBody flush>
            {timeline.length === 0 ? (
              <EmptyState
                title="Nothing yet"
                body="This customer exists but has no calls or appointments against them."
              />
            ) : (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {timeline.map((entry) => (
                  <li key={`${entry.kind}-${entry.id}`}>{entry.node}</li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>

        <div className="nv-stack">
          <CustomerNotes
            businessSlug={context.slug}
            customerId={customer.id}
            name={customer.name ?? ''}
            email={customer.email ?? ''}
            notes={customer.notes ?? ''}
            tags={customer.tags.join(', ')}
            canEdit={canManage(context.role)}
            action={saveCustomerAction}
          />

          <Card>
            <CardHead title="Consent" />
            <CardBody>
              <dl className="nv-kv">
                <dt>Recording</dt>
                <dd>{customer.consentRecording ? 'Agreed' : 'Not agreed'}</dd>
                <dt>Erased</dt>
                <dd>{customer.erasedAt === null ? 'No' : fmt.dayLong(tz, customer.erasedAt)}</dd>
              </dl>
              <p className="nv-small nv-muted" style={{ marginTop: 'var(--sp-3)' }}>
                The full, append-only record of what this caller was asked and what they
                answered lives in the{' '}
                <Link href={`/app/${context.slug}/settings/compliance`}>consent log</Link>.
              </p>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
