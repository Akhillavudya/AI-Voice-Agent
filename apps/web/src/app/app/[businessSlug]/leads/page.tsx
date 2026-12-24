/**
 * Leads. A lead is a caller Nova could not book — someone who asked the price and said
 * they would think about it. They are the reason the phone was worth answering even
 * when nothing was booked, so they get a board rather than a list.
 */

import Link from 'next/link'
import { withTenant } from '@nova/db'
import { EmptyState, StatTile } from '@nova/ui'
import { requireBusiness, canManage } from '@/lib/business'
import { PageHeader } from '@/components/app/bits'
import { LeadBoard, type BoardLead } from '@/components/app/lead-board'
import { moveLeadAction } from './actions'
import { lastDays } from '@/lib/metrics'
import * as fmt from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string }>
}

export default async function LeadsPage({ params }: PageProps) {
  const { businessSlug } = await params
  const context = await requireBusiness(businessSlug)
  const tz = context.timeZone
  const now = new Date()
  const month = lastDays(tz, 30, now)

  const { leads, thisMonth, converted } = await withTenant(context.businessId, async (tx) => {
    const [leads, thisMonth, converted] = await Promise.all([
      tx.lead.findMany({
        where: { erasedAt: null },
        orderBy: { createdAt: 'desc' },
        take: 200,
        select: {
          id: true,
          name: true,
          phone: true,
          interest: true,
          status: true,
          preferredTime: true,
          createdAt: true,
          callId: true,
        },
      }),
      tx.lead.count({ where: { erasedAt: null, createdAt: { gte: month.start, lt: month.end } } }),
      tx.lead.count({
        where: {
          erasedAt: null,
          status: 'converted',
          createdAt: { gte: month.start, lt: month.end },
        },
      }),
    ])
    return { leads, thisMonth, converted }
  })

  const board: BoardLead[] = leads.map((lead) => ({
    id: lead.id,
    name: lead.name,
    phone: fmt.phone(lead.phone),
    interest: lead.interest,
    status: lead.status,
    preferredTime: lead.preferredTime,
    when: fmt.ago(lead.createdAt, now),
    callHref: lead.callId === null ? null : `/app/${context.slug}/calls/${lead.callId}`,
  }))

  const open = board.filter((lead) => lead.status === 'new' || lead.status === 'contacted').length

  return (
    <div className="nv-page">
      <PageHeader
        title="Leads"
        description="Callers who did not book. Chase them before they call someone else."
      />

      <div className="nv-tiles">
        <StatTile label="Waiting on you" value={fmt.number(open)} hint="New and contacted" />
        <StatTile label="Captured this month" value={fmt.number(thisMonth)} />
        <StatTile
          label="Won this month"
          value={fmt.number(converted)}
          hint={thisMonth === 0 ? 'No leads yet' : `${fmt.percent(converted / thisMonth)} of them`}
        />
        <StatTile label="On the board" value={fmt.number(board.length)} hint="Last 200" />
      </div>

      {board.length === 0 ? (
        <section className="nv-card">
          <EmptyState
            title="No leads yet"
            body="When a caller asks about a price or a service and does not book, Nova captures their name, number and what they wanted. Those land here."
            action={
              <Link className="nv-btn" href={`/app/${context.slug}/receptionist`}>
                Try it in the test panel
              </Link>
            }
          />
        </section>
      ) : (
        <LeadBoard
          businessSlug={context.slug}
          leads={board}
          canEdit={canManage(context.role)}
          move={moveLeadAction}
        />
      )}
    </div>
  )
}
