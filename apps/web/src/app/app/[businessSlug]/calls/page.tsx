/**
 * The call log. Dense on desktop, stacked cards under 760px — the same rows either
 * way, because a table that scrolls sideways on a phone is a table nobody reads.
 *
 * Filters live in the URL rather than in component state. That makes a filtered view
 * a link an owner can bookmark or send to a manager, and it means the back button
 * does what people expect.
 */

import Link from 'next/link'
import { withTenant, type Prisma } from '@nova/db'
import { EmptyState } from '@nova/ui'
import { addLocalDays, localDateOf, wallToInstant } from '@nova/core'
import { requireBusiness } from '@/lib/business'
import { CallOutcome, FilterChips, NoMatches, PageHeader, Pager } from '@/components/app/bits'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PAGE_SIZE = 40

const WINDOWS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
] as const

const OUTCOMES = [
  { value: 'all', label: 'Everything' },
  { value: 'handled', label: 'Handled' },
  { value: 'transferred', label: 'Transferred' },
  { value: 'booked', label: 'Booked' },
  { value: 'missed', label: 'Not answered' },
] as const

interface PageProps {
  params: Promise<{ businessSlug: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function one(value: string | string[] | undefined, fallback: string): string {
  if (Array.isArray(value)) return value[0] ?? fallback
  return value ?? fallback
}

export default async function CallsPage({ params, searchParams }: PageProps) {
  const { businessSlug } = await params
  const query = await searchParams
  const context = await requireBusiness(businessSlug)
  const tz = context.timeZone
  const now = new Date()

  const days = one(query['days'], '30')
  const outcome = one(query['outcome'], 'all')
  const search = one(query['q'], '').trim()
  const page = Math.max(1, Number.parseInt(one(query['page'], '1'), 10) || 1)

  const where: Prisma.CallWhereInput = {}

  if (days !== 'all') {
    const span = Number.parseInt(days, 10)
    const today = localDateOf(tz, now.getTime())
    where.startedAt = { gte: wallToInstant(tz, addLocalDays(today, -(span - 1)), '00:00') }
  }

  if (outcome === 'handled') where.resolvedByAi = true
  if (outcome === 'transferred') where.transferred = true
  if (outcome === 'missed') where.answeredAt = null
  if (outcome === 'booked') where.appointments = { some: {} }

  // Digits only: an owner searching for a caller types "98765" or "+91 98765 43210",
  // and the stored value is E.164 with no spaces.
  if (search.length > 0) {
    const digits = search.replace(/[^\d]/g, '')
    where.OR = [
      { fromNumber: { contains: digits.length > 0 ? digits : search } },
      { summary: { contains: search, mode: 'insensitive' } },
      { customer: { name: { contains: search, mode: 'insensitive' } } },
    ]
  }

  const [total, calls] = await withTenant(context.businessId, async (tx) =>
    Promise.all([
      tx.call.count({ where }),
      tx.call.findMany({
        where,
        orderBy: { startedAt: 'desc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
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
          costMinor: true,
          customer: { select: { name: true } },
          _count: { select: { appointments: true, toolInvocations: true } },
        },
      }),
    ]),
  )

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const filtered = outcome !== 'all' || search.length > 0 || days !== '30'

  const linkWith = (patch: Record<string, string>): string => {
    const next = new URLSearchParams({ days, outcome, ...(search.length > 0 ? { q: search } : {}) })
    for (const [key, value] of Object.entries(patch)) next.set(key, value)
    next.delete('page')
    if (patch['page'] !== undefined) next.set('page', patch['page'])
    return `/app/${context.slug}/calls?${next.toString()}`
  }

  return (
    <div className="nv-page">
      <PageHeader
        title="Calls"
        description="Every call Nova answered, with what it did and what it said."
      />

      <form className="nv-filters" action={`/app/${context.slug}/calls`} role="search">
        <input type="hidden" name="days" value={days} />
        <input type="hidden" name="outcome" value={outcome} />
        <label className="nv-visually-hidden" htmlFor="call-search">
          Search calls by number, name or summary
        </label>
        <input
          className="nv-input nv-filters__search"
          id="call-search"
          name="q"
          type="search"
          defaultValue={search}
          placeholder="Number, name or what was said"
        />
        <button className="nv-btn" type="submit">
          Search
        </button>
        <FilterChips
          options={WINDOWS}
          current={days}
          hrefFor={(value) => linkWith({ days: value })}
          label="Time range"
        />
        <FilterChips
          options={OUTCOMES}
          current={outcome}
          hrefFor={(value) => linkWith({ outcome: value })}
          label="Outcome"
        />
      </form>

      <section className="nv-card">
        {calls.length === 0 ? (
          filtered ? (
            <NoMatches resetHref={`/app/${context.slug}/calls`} />
          ) : (
            <EmptyState
              title="No calls yet"
              body="Nova has not answered a call for this business. Point your number at it, or type at the agent from the receptionist page to see what a call looks like here."
              action={
                <Link className="nv-btn nv-btn--primary" href={`/app/${context.slug}/phone`}>
                  Set up the number
                </Link>
              }
            />
          )
        ) : (
          <>
            <div className="nv-tablewrap" data-collapses="true">
              <table className="nv-table">
                <caption className="nv-visually-hidden">Calls, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Caller</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">What happened</th>
                    <th scope="col" className="nv-table__num">
                      Tools
                    </th>
                    <th scope="col" className="nv-table__num">
                      Length
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {calls.map((call) => (
                    <tr key={call.id}>
                      <td>
                        <Link
                          className="nv-table__link"
                          href={`/app/${context.slug}/calls/${call.id}`}
                        >
                          {fmt.relativeDateTime(tz, call.startedAt, now)}
                        </Link>
                      </td>
                      <td>
                        {call.customer?.name ?? fmt.phone(call.fromNumber)}
                        {call.customer?.name === undefined || call.customer.name === null ? null : (
                          <span className="nv-table__sub"> · {fmt.phoneTail(call.fromNumber)}</span>
                        )}
                      </td>
                      <td>
                        <CallOutcome
                          transferred={call.transferred}
                          resolvedByAi={call.resolvedByAi}
                          answeredAt={call.answeredAt}
                          state={call.state}
                        />
                      </td>
                      <td>
                        {call.summary === null ? (
                          <span className="nv-muted">—</span>
                        ) : (
                          fmt.truncate(call.summary, 70)
                        )}
                        {call._count.appointments > 0 ? (
                          <span className="nv-table__sub"> · booked</span>
                        ) : null}
                      </td>
                      <td className="nv-table__num">{call._count.toolInvocations}</td>
                      <td className="nv-table__num">{fmt.clock(call.durationSec)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="nv-cards">
              {calls.map((call) => (
                <Link
                  className="nv-cardrow"
                  href={`/app/${context.slug}/calls/${call.id}`}
                  key={call.id}
                >
                  <span className="nv-cardrow__top">
                    <strong>{call.customer?.name ?? fmt.phone(call.fromNumber)}</strong>
                    <CallOutcome
                      transferred={call.transferred}
                      resolvedByAi={call.resolvedByAi}
                      answeredAt={call.answeredAt}
                      state={call.state}
                    />
                  </span>
                  {call.summary === null ? null : (
                    <span className="nv-muted">{fmt.truncate(call.summary, 100)}</span>
                  )}
                  <span className="nv-cardrow__meta">
                    <span>{fmt.relativeDateTime(tz, call.startedAt, now)}</span>
                    <span>{fmt.clock(call.durationSec)}</span>
                    <span>{call._count.toolInvocations} tool calls</span>
                  </span>
                </Link>
              ))}
            </div>

            <Pager
              page={page}
              pageCount={pageCount}
              total={total}
              noun="calls"
              hrefFor={(next) => linkWith({ page: String(next) })}
            />
          </>
        )}
      </section>
    </div>
  )
}
