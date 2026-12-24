/**
 * Services. The price list the agent quotes from — which is why the empty state here
 * is a blocker rather than a suggestion: with no services, Nova cannot answer "how
 * much is a haircut" with anything except "I don't know".
 */

import Link from 'next/link'
import { withTenant } from '@nova/db'
import { ConfirmAction, EmptyState } from '@nova/ui'
import { requireBusiness, canManage } from '@/lib/business'
import { PageHeader } from '@/components/app/bits'
import { ServiceForm } from '@/components/app/service-form'
import { deleteServiceAction, saveServiceAction } from './actions'
import { industryOr } from '@/lib/industries'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string }>
}

export default async function ServicesPage({ params }: PageProps) {
  const { businessSlug } = await params
  const context = await requireBusiness(businessSlug)
  const manage = canManage(context.role)

  const { services, staff } = await withTenant(context.businessId, async (tx) => {
    const [services, staff] = await Promise.all([
      tx.service.findMany({
        where: { deletedAt: null },
        orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          description: true,
          priceMinor: true,
          durationMin: true,
          bufferBeforeMin: true,
          bufferAfterMin: true,
          isActive: true,
          serviceStaff: { select: { staffId: true } },
          _count: { select: { appointments: true } },
        },
      }),
      tx.staff.findMany({
        where: { deletedAt: null, isActive: true },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
    ])
    return { services, staff }
  })

  const suggestion = industryOr(context.industry)

  return (
    <div className="nv-page">
      <PageHeader
        title="Services"
        description="What you offer, how long it takes and what it costs. Nova quotes from exactly this."
      />

      <section className="nv-card">
        <header className="nv-card__head">
          <h2 className="nv-card__title">{services.length} services</h2>
          {staff.length === 0 ? (
            <Link className="nv-btn nv-btn--sm" href={`/app/${context.slug}/staff`}>
              Add staff first
            </Link>
          ) : null}
        </header>

        {services.length === 0 ? (
          <EmptyState
            title="No services yet"
            body={`Nova cannot quote a price it has never been given. Add your first — for a ${suggestion.name.toLowerCase()} that is usually something like "${suggestion.services[0]?.name ?? 'a standard appointment'}".`}
            action={
              manage ? (
                <a className="nv-btn nv-btn--primary" href="#add-service">
                  Add a service
                </a>
              ) : undefined
            }
          />
        ) : (
          <div className="nv-tablewrap">
            <table className="nv-table">
              <caption className="nv-visually-hidden">Services</caption>
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col" className="nv-table__num">
                    Price
                  </th>
                  <th scope="col" className="nv-table__num">
                    Duration
                  </th>
                  <th scope="col" className="nv-table__num">
                    Buffers
                  </th>
                  <th scope="col" className="nv-table__num">
                    Booked
                  </th>
                  <th scope="col">Offered</th>
                  {manage ? <th scope="col" /> : null}
                </tr>
              </thead>
              <tbody>
                {services.map((service) => (
                  <tr key={service.id}>
                    <td>
                      <strong>{service.name}</strong>
                      {service.serviceStaff.length === 0 ? (
                        <span className="nv-table__sub"> · nobody assigned</span>
                      ) : (
                        <span className="nv-table__sub">
                          {' '}
                          · {service.serviceStaff.length} can do it
                        </span>
                      )}
                    </td>
                    <td className="nv-table__num">
                      {service.priceMinor === 0 ? 'Free' : fmt.money(service.priceMinor)}
                    </td>
                    <td className="nv-table__num">{fmt.minutes(service.durationMin)}</td>
                    <td className="nv-table__num nv-table__sub">
                      {service.bufferBeforeMin}/{service.bufferAfterMin}
                    </td>
                    <td className="nv-table__num">{service._count.appointments}</td>
                    <td>
                      {service.isActive ? (
                        <span className="nv-badge nv-badge--ok">Yes</span>
                      ) : (
                        <span className="nv-badge nv-badge--neutral">Hidden</span>
                      )}
                    </td>
                    {manage ? (
                      <td>
                        <ConfirmAction
                          action={deleteServiceAction}
                          fields={{ businessSlug: context.slug, serviceId: service.id }}
                          label="Delete"
                          verb="Delete"
                          name={service.name}
                          description={`Nova will stop offering ${service.name} on calls. The ${service._count.appointments} appointment${service._count.appointments === 1 ? '' : 's'} already booked against it keep their name and price.`}
                          confirmLabel="Delete service"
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

      {manage
        ? services.map((service) => (
            <section className="nv-card" key={service.id}>
              <details>
                <summary
                  className="nv-card__head"
                  style={{ cursor: 'pointer', listStyle: 'none' }}
                >
                  <span className="nv-card__title">Edit {service.name}</span>
                  <span className="nv-small nv-muted">
                    {fmt.money(service.priceMinor)} · {fmt.minutes(service.durationMin)}
                  </span>
                </summary>
                <div className="nv-card__body">
                  <ServiceForm
                    businessSlug={context.slug}
                    idPrefix={`svc-${service.id}`}
                    staff={staff}
                    submitLabel="Save service"
                    action={saveServiceAction}
                    draft={{
                      id: service.id,
                      name: service.name,
                      description: service.description ?? '',
                      priceRupees: (service.priceMinor / 100).toFixed(2),
                      durationMin: service.durationMin,
                      bufferBeforeMin: service.bufferBeforeMin,
                      bufferAfterMin: service.bufferAfterMin,
                      isActive: service.isActive,
                      staffIds: service.serviceStaff.map((row) => row.staffId),
                    }}
                  />
                </div>
              </details>
            </section>
          ))
        : null}

      {manage ? (
        <section className="nv-card" id="add-service">
          <header className="nv-card__head">
            <h2 className="nv-card__title">Add a service</h2>
          </header>
          <div className="nv-card__body">
            <ServiceForm
              businessSlug={context.slug}
              idPrefix="svc-new"
              staff={staff}
              submitLabel="Add service"
              action={saveServiceAction}
              draft={{
                name: '',
                description: '',
                priceRupees: '',
                durationMin: suggestion.services[0]?.durationMin ?? 30,
                bufferBeforeMin: 0,
                bufferAfterMin: 0,
                isActive: true,
                staffIds: staff.map((member) => member.id),
              }}
            />
          </div>
        </section>
      ) : null}
    </div>
  )
}
