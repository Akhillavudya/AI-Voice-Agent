/**
 * Customers. One row per phone number, which is the only identifier a phone call
 * reliably provides — names are what people give when asked, and half of them do not.
 */

import Link from 'next/link'
import { withTenant, type Prisma } from '@nova/db'
import { EmptyState } from '@nova/ui'
import { requireBusiness } from '@/lib/business'
import { NoMatches, PageHeader, Pager } from '@/components/app/bits'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PAGE_SIZE = 40

interface PageProps {
  params: Promise<{ businessSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function one(value: string | string[] | undefined, fallback: string): string {
  if (Array.isArray(value)) return value[0] ?? fallback
  return value ?? fallback
}

export default async function CustomersPage({ params, searchParams }: PageProps) {
  const { businessSlug } = await params
  const query = await searchParams
  const context = await requireBusiness(businessSlug)
  const now = new Date()

  const search = one(query['q'], '').trim()
  const page = Math.max(1, Number.parseInt(one(query['page'], '1'), 10) || 1)

  const where: Prisma.CustomerWhereInput = { erasedAt: null }
  if (search.length > 0) {
    const digits = search.replace(/[^\d]/g, '')
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      ...(digits.length > 0 ? [{ phone: { contains: digits } }] : []),
    ]
  }

  const [total, customers] = await withTenant(context.businessId, async (tx) =>
    Promise.all([
      tx.customer.count({ where }),
      tx.customer.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          tags: true,
          createdAt: true,
          _count: { select: { appointments: true, calls: true } },
          calls: { orderBy: { startedAt: 'desc' }, take: 1, select: { startedAt: true } },
        },
      }),
    ]),
  )

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const linkFor = (nextPage: number): string => {
    const next = new URLSearchParams(search.length > 0 ? { q: search } : {})
    if (nextPage > 1) next.set('page', String(nextPage))
    const suffix = next.toString()
    return `/app/${context.slug}/customers${suffix.length > 0 ? `?${suffix}` : ''}`
  }

  return (
    <div className="nv-page">
      <PageHeader
        title="Customers"
        description="Everyone who has called, and what they booked."
      />

      <form className="nv-filters" action={`/app/${context.slug}/customers`} role="search">
        <label className="nv-visually-hidden" htmlFor="customer-search">
          Search customers by name or number
        </label>
        <input
          className="nv-input nv-filters__search"
          id="customer-search"
          name="q"
          type="search"
          defaultValue={search}
          placeholder="Name or phone number"
        />
        <button className="nv-btn" type="submit">
          Search
        </button>
        {search.length > 0 ? (
          <Link className="nv-btn nv-btn--ghost" href={`/app/${context.slug}/customers`}>
            Clear
          </Link>
        ) : null}
      </form>

      <section className="nv-card">
        {customers.length === 0 ? (
          search.length > 0 ? (
            <NoMatches resetHref={`/app/${context.slug}/customers`} />
          ) : (
            <EmptyState
              title="No customers yet"
              body="Nova creates a customer the first time someone calls and books. They will start appearing here on their own."
              action={
                <Link className="nv-btn" href={`/app/${context.slug}/appointments`}>
                  Add a booking by hand
                </Link>
              }
            />
          )
        ) : (
          <>
            <div className="nv-tablewrap" data-collapses="true">
              <table className="nv-table">
                <caption className="nv-visually-hidden">Customers</caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Phone</th>
                    <th scope="col" className="nv-table__num">
                      Calls
                    </th>
                    <th scope="col" className="nv-table__num">
                      Appointments
                    </th>
                    <th scope="col">Last heard from</th>
                    <th scope="col">Tags</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((customer) => (
                    <tr key={customer.id}>
                      <td>
                        <Link
                          className="nv-table__link"
                          href={`/app/${context.slug}/customers/${customer.id}`}
                        >
                          {customer.name ?? 'Name not given'}
                        </Link>
                      </td>
                      <td className="nv-num">{fmt.phone(customer.phone)}</td>
                      <td className="nv-table__num">{customer._count.calls}</td>
                      <td className="nv-table__num">{customer._count.appointments}</td>
                      <td>
                        {customer.calls[0] === undefined
                          ? fmt.ago(customer.createdAt, now)
                          : fmt.ago(customer.calls[0].startedAt, now)}
                      </td>
                      <td className="nv-table__sub">
                        {customer.tags.length === 0 ? '—' : customer.tags.join(', ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="nv-cards">
              {customers.map((customer) => (
                <Link
                  className="nv-cardrow"
                  href={`/app/${context.slug}/customers/${customer.id}`}
                  key={customer.id}
                >
                  <span className="nv-cardrow__top">
                    <strong>{customer.name ?? 'Name not given'}</strong>
                  </span>
                  <span className="nv-cardrow__meta">
                    <span>{fmt.phone(customer.phone)}</span>
                    <span>{customer._count.appointments} booked</span>
                    <span>{customer._count.calls} calls</span>
                  </span>
                </Link>
              ))}
            </div>

            <Pager
              page={page}
              pageCount={pageCount}
              total={total}
              noun="customers"
              hrefFor={linkFor}
            />
          </>
        )}
      </section>
    </div>
  )
}
