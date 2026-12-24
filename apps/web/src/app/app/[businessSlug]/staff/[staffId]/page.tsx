/**
 * One staff member: their details, their weekly hours, their time off, and what they
 * have coming up.
 */

import { notFound } from 'next/navigation'
import { withTenant } from '@nova/db'
import { Card, CardBody, CardHead, ConfirmAction, EmptyState } from '@nova/ui'
import { requireBusiness, canManage } from '@/lib/business'
import { PageHeader, AppointmentStatus } from '@/components/app/bits'
import { ScheduleEditor, StaffForm } from '@/components/app/staff-form'
import { TimeOffForm } from '@/components/app/time-off-form'
import {
  addTimeOffAction,
  deleteTimeOffAction,
  saveScheduleAction,
  saveStaffAction,
} from '../actions'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string; staffId: string }>
}

export default async function StaffMemberPage({ params }: PageProps) {
  const { businessSlug, staffId } = await params
  const context = await requireBusiness(businessSlug)
  const tz = context.timeZone
  const now = new Date()
  const manage = canManage(context.role)

  const { member, businessHours } = await withTenant(context.businessId, async (tx) => {
    const [member, businessHours] = await Promise.all([
      tx.staff.findUnique({
        where: { id: staffId },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          color: true,
          isActive: true,
          deletedAt: true,
          schedules: { orderBy: { weekday: 'asc' }, select: { weekday: true, startsAt: true, endsAt: true } },
          timeOff: {
            where: { endsAt: { gte: now } },
            orderBy: { startsAt: 'asc' },
            select: { id: true, startsAt: true, endsAt: true, reason: true },
          },
          serviceStaff: { select: { service: { select: { id: true, name: true } } } },
          appointments: {
            where: { startsAt: { gte: now }, status: { notIn: ['cancelled', 'no_show'] } },
            orderBy: { startsAt: 'asc' },
            take: 10,
            select: {
              id: true,
              startsAt: true,
              status: true,
              customer: { select: { name: true, phone: true } },
              service: { select: { name: true } },
            },
          },
        },
      }),
      tx.businessHours.findMany({
        where: { isClosed: false },
        orderBy: [{ weekday: 'asc' }, { opensAt: 'asc' }],
        select: { weekday: true, opensAt: true, closesAt: true },
      }),
    ])
    return { member, businessHours }
  })

  if (member === null || member.deletedAt !== null) notFound()

  const hoursLabels = businessHours.map((row) => ({
    weekday: row.weekday,
    label: `open ${fmt.spokenTimeOfDay(fmt.timeOfDay(row.opensAt))}–${fmt.spokenTimeOfDay(fmt.timeOfDay(row.closesAt))}`,
  }))

  return (
    <div className="nv-page">
      <PageHeader
        crumbs={[{ href: `/app/${context.slug}/staff`, label: 'Team' }, { label: member.name }]}
        title={member.name}
        description={
          member.serviceStaff.length === 0
            ? 'Not assigned to any service yet, so Nova will never offer their time.'
            : `Can do ${member.serviceStaff.map((row) => row.service.name).join(', ')}`
        }
      />

      {member.serviceStaff.length === 0 ? (
        <div className="nv-alert nv-alert--warn">
          <div>
            {member.name} is not assigned to a service, so callers will never be offered
            their time. Tick them on the services they perform.
          </div>
        </div>
      ) : null}

      <div className="nv-cols nv-cols--32">
        <div className="nv-stack">
          <Card>
            <CardHead title="Weekly hours" />
            <CardBody>
              {manage ? (
                <ScheduleEditor
                  businessSlug={context.slug}
                  staffId={member.id}
                  businessHours={hoursLabels}
                  action={saveScheduleAction}
                  rows={member.schedules.map((row) => ({
                    weekday: row.weekday,
                    startsAt: fmt.timeOfDay(row.startsAt),
                    endsAt: fmt.timeOfDay(row.endsAt),
                  }))}
                />
              ) : member.schedules.length === 0 ? (
                <p className="nv-muted">Available whenever the business is open.</p>
              ) : (
                <dl className="nv-kv">
                  {member.schedules.map((row) => (
                    <div key={`${row.weekday}-${row.startsAt.toISOString()}`} style={{ display: 'contents' }}>
                      <dt>{fmt.WEEKDAY_NAMES[row.weekday]}</dt>
                      <dd>
                        {fmt.spokenTimeOfDay(fmt.timeOfDay(row.startsAt))} –{' '}
                        {fmt.spokenTimeOfDay(fmt.timeOfDay(row.endsAt))}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHead title="Time off" />
            <CardBody flush>
              {member.timeOff.length === 0 ? (
                <EmptyState
                  title="No time off booked"
                  body="Add leave, a wedding, or a half day and Nova stops offering those hours immediately."
                />
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {member.timeOff.map((entry) => (
                    <li className="nv-cardrow" key={entry.id}>
                      <span className="nv-cardrow__top">
                        <strong>{entry.reason ?? 'Time off'}</strong>
                        {manage ? (
                          <ConfirmAction
                            action={deleteTimeOffAction}
                            fields={{
                              businessSlug: context.slug,
                              staffId: member.id,
                              timeOffId: entry.id,
                            }}
                            label="Remove"
                            verb="Remove"
                            name={`${entry.reason ?? 'time off'} from ${fmt.day(tz, entry.startsAt)}`}
                            description={`${member.name} becomes bookable again for ${fmt.day(tz, entry.startsAt)} to ${fmt.day(tz, entry.endsAt)}.`}
                            confirmLabel="Remove time off"
                          />
                        ) : null}
                      </span>
                      <span className="nv-cardrow__meta">
                        <span>
                          {fmt.dateTime(tz, entry.startsAt)} → {fmt.dateTime(tz, entry.endsAt)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>

          {manage ? (
            <Card>
              <CardHead title="Add time off" />
              <CardBody>
                <TimeOffForm
                  businessSlug={context.slug}
                  staffId={member.id}
                  action={addTimeOffAction}
                />
              </CardBody>
            </Card>
          ) : null}
        </div>

        <div className="nv-stack">
          {manage ? (
            <Card>
              <CardHead title="Details" />
              <CardBody>
                <StaffForm
                  businessSlug={context.slug}
                  idPrefix={`staff-${member.id}`}
                  submitLabel="Save details"
                  action={saveStaffAction}
                  draft={{
                    id: member.id,
                    name: member.name,
                    email: member.email ?? '',
                    phone: member.phone ?? '',
                    color: member.color,
                    isActive: member.isActive,
                  }}
                />
              </CardBody>
            </Card>
          ) : null}

          <Card>
            <CardHead title="Coming up" />
            <CardBody flush>
              {member.appointments.length === 0 ? (
                <EmptyState
                  title="Nothing booked"
                  body={`${member.name} has no upcoming appointments.`}
                />
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {member.appointments.map((appointment) => (
                    <li className="nv-cardrow" key={appointment.id}>
                      <span className="nv-cardrow__top">
                        <strong>
                          {appointment.customer.name ?? fmt.phone(appointment.customer.phone)}
                        </strong>
                        <AppointmentStatus status={appointment.status} />
                      </span>
                      <span className="nv-cardrow__meta">
                        <span>{fmt.relativeDateTime(tz, appointment.startsAt, now)}</span>
                        <span>{appointment.service.name}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  )
}
