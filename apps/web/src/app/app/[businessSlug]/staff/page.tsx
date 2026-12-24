/**
 * The team. Availability is the intersection of business hours, a staff schedule and
 * the person's time off, so this list is where a caller's "is Rituparna free?" is
 * actually answered.
 */

import Link from 'next/link'
import { withTenant } from '@nova/db'
import { ConfirmAction, EmptyState } from '@nova/ui'
import { requireBusiness, canManage } from '@/lib/business'
import { PageHeader } from '@/components/app/bits'
import { StaffForm } from '@/components/app/staff-form'
import { deleteStaffAction, saveStaffAction } from './actions'
import { industryOr } from '@/lib/industries'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string }>
}

export default async function StaffPage({ params }: PageProps) {
  const { businessSlug } = await params
  const context = await requireBusiness(businessSlug)
  const manage = canManage(context.role)
  const industry = industryOr(context.industry)

  const staff = await withTenant(context.businessId, async (tx) =>
    tx.staff.findMany({
      where: { deletedAt: null },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        color: true,
        isActive: true,
        _count: { select: { schedules: true, appointments: true, serviceStaff: true } },
      },
    }),
  )

  return (
    <div className="nv-page">
      <PageHeader
        title={industry.staffNounPlural}
        description="Who does the work, when they work, and what they can do."
      />

      <section className="nv-card">
        <header className="nv-card__head">
          <h2 className="nv-card__title">{staff.length} on the team</h2>
        </header>

        {staff.length === 0 ? (
          <EmptyState
            title="Nobody on the team yet"
            body={`Nova needs at least one ${industry.staffNoun.toLowerCase()} before it can offer anyone a time. Add yourself if you work alone — that is the normal answer.`}
            action={
              manage ? (
                <a className="nv-btn nv-btn--primary" href="#add-staff">
                  Add someone
                </a>
              ) : undefined
            }
          />
        ) : (
          <div className="nv-tablewrap">
            <table className="nv-table">
              <caption className="nv-visually-hidden">Staff</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Contact</th>
                  <th scope="col" className="nv-table__num">
                    Services
                  </th>
                  <th scope="col">Weekly hours</th>
                  <th scope="col" className="nv-table__num">
                    Appointments
                  </th>
                  <th scope="col">Working</th>
                  {manage ? <th scope="col" /> : null}
                </tr>
              </thead>
              <tbody>
                {staff.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <span className="nv-row">
                        <span
                          className="nv-dot"
                          style={{ background: member.color }}
                          aria-hidden="true"
                        />
                        <Link
                          className="nv-table__link"
                          href={`/app/${context.slug}/staff/${member.id}`}
                        >
                          {member.name}
                        </Link>
                      </span>
                    </td>
                    <td className="nv-table__sub">{member.phone ?? member.email ?? '—'}</td>
                    <td className="nv-table__num">{member._count.serviceStaff}</td>
                    <td className="nv-table__sub">
                      {member._count.schedules === 0
                        ? 'Whenever you are open'
                        : `${member._count.schedules} days set`}
                    </td>
                    <td className="nv-table__num">{member._count.appointments}</td>
                    <td>
                      {member.isActive ? (
                        <span className="nv-badge nv-badge--ok">Yes</span>
                      ) : (
                        <span className="nv-badge nv-badge--neutral">No</span>
                      )}
                    </td>
                    {manage ? (
                      <td>
                        <ConfirmAction
                          action={deleteStaffAction}
                          fields={{ businessSlug: context.slug, staffId: member.id }}
                          label="Remove"
                          verb="Remove"
                          name={member.name}
                          description={`Nova will stop offering ${member.name}'s time to callers. Their ${member._count.appointments} existing appointment${member._count.appointments === 1 ? '' : 's'} stay in the diary.`}
                          confirmLabel="Remove from team"
                        />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {manage ? (
        <section className="nv-card" id="add-staff">
          <header className="nv-card__head">
            <h2 className="nv-card__title">Add a {industry.staffNoun.toLowerCase()}</h2>
          </header>
          <div className="nv-card__body">
            <StaffForm
              businessSlug={context.slug}
              idPrefix="staff-new"
              submitLabel="Add to team"
              action={saveStaffAction}
              draft={{ name: '', email: '', phone: '', color: '#6366f1', isActive: true }}
            />
          </div>
        </section>
      ) : null}
    </div>
  )
}
