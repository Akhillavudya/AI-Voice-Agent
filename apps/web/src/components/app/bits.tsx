/**
 * Small dashboard pieces used on more than one page: the page header, breadcrumbs,
 * the status badges, and the filter chip row.
 *
 * The badge tone tables are here rather than inline so that "cancelled" is the same
 * red on the appointments list, the calendar, the customer history and the call
 * detail. A status that changes colour between two screens is a status people stop
 * reading.
 */

import type { ReactNode } from 'react'
import Link from 'next/link'
import { Badge, EmptyState, type Tone } from '@nova/ui'
import { humanise } from '@/lib/format'

export function PageHeader({
  title,
  description,
  actions,
  crumbs,
}: {
  title: string
  description?: string
  actions?: ReactNode
  crumbs?: readonly { readonly href?: string; readonly label: string }[]
}) {
  return (
    <div>
      {crumbs === undefined ? null : (
        <nav className="nv-crumb" aria-label="Breadcrumb">
          {crumbs.map((crumb, i) => (
            <span key={crumb.label}>
              {i === 0 ? null : <span aria-hidden="true"> / </span>}
              {crumb.href === undefined ? (
                crumb.label
              ) : (
                <Link href={crumb.href}>{crumb.label}</Link>
              )}
            </span>
          ))}
        </nav>
      )}
      <div className="nv-page__head">
        <div>
          <h1>{title}</h1>
          {description === undefined ? null : <p>{description}</p>}
        </div>
        {actions === undefined ? null : <div className="nv-page__actions">{actions}</div>}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------- badges */

const APPOINTMENT_TONES: Record<string, Tone> = {
  scheduled: 'info',
  confirmed: 'ok',
  completed: 'neutral',
  cancelled: 'danger',
  no_show: 'warn',
}

export function AppointmentStatus({ status }: { status: string }) {
  return <Badge tone={APPOINTMENT_TONES[status] ?? 'neutral'}>{humanise(status)}</Badge>
}

const LEAD_TONES: Record<string, Tone> = {
  new: 'warn',
  contacted: 'info',
  qualified: 'info',
  converted: 'ok',
  lost: 'neutral',
}

export function LeadStatusBadge({ status }: { status: string }) {
  return <Badge tone={LEAD_TONES[status] ?? 'neutral'}>{humanise(status)}</Badge>
}

/**
 * What happened on a call, in one word. Derived rather than stored: `resolved_by_ai`,
 * `transferred` and a null `answered_at` are three separate columns and an owner wants
 * one answer.
 */
export function CallOutcome({
  transferred,
  resolvedByAi,
  answeredAt,
  state,
}: {
  transferred: boolean
  resolvedByAi: boolean
  answeredAt: Date | null
  state: string
}) {
  if (state === 'voicemail') return <Badge tone="warn">Voicemail</Badge>
  if (transferred) return <Badge tone="info">Transferred</Badge>
  if (answeredAt === null) return <Badge tone="danger">Not answered</Badge>
  if (resolvedByAi)
    return (
      <Badge tone="ok" dot>
        Handled
      </Badge>
    )
  if (state !== 'ended') return <Badge tone="info">In progress</Badge>
  return <Badge tone="neutral">Ended</Badge>
}

const TOOL_TONES: Record<string, 'ok' | 'error' | 'rejected'> = {
  ok: 'ok',
  error: 'error',
  rejected: 'rejected',
}

/**
 * `check_availability → 3 slots · 41 ms`. The chip that makes an owner believe the
 * answer came from their data (MASTER-PLAN 7.3).
 */
export function ToolChip({
  name,
  status,
  summary,
  durationMs,
}: {
  name: string
  status: string
  summary: string
  durationMs: number
}) {
  return (
    <span className="nv-toolchip" data-status={TOOL_TONES[status] ?? 'ok'}>
      <b>{name}</b>
      <span aria-hidden="true">→</span>
      {summary}
      <span aria-hidden="true">·</span>
      {durationMs} ms
    </span>
  )
}

/* -------------------------------------------------------------------- chips */

export function FilterChips({
  options,
  current,
  hrefFor,
  label,
}: {
  options: readonly { readonly value: string; readonly label: string }[]
  current: string
  hrefFor: (value: string) => string
  label: string
}) {
  return (
    <nav className="nv-chips" aria-label={label}>
      {options.map((option) => (
        <Link
          className="nv-chip"
          href={hrefFor(option.value)}
          key={option.value}
          {...(option.value === current ? { 'aria-current': 'true' as const } : {})}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  )
}

/* ------------------------------------------------------------------- empties */

/** The empty state a list shows when a filter, not the data, is the reason. */
export function NoMatches({ resetHref }: { resetHref: string }) {
  return (
    <EmptyState
      title="Nothing matches these filters"
      body="Widen the date range or clear the search to see everything again."
      action={
        <Link className="nv-btn" href={resetHref}>
          Clear filters
        </Link>
      }
    />
  )
}

export function Pager({
  page,
  pageCount,
  total,
  hrefFor,
  noun,
}: {
  page: number
  pageCount: number
  total: number
  hrefFor: (page: number) => string
  noun: string
}) {
  if (pageCount <= 1) {
    return (
      <div className="nv-pager">
        <span>
          {total} {noun}
        </span>
      </div>
    )
  }

  return (
    <div className="nv-pager">
      <span>
        Page {page} of {pageCount} · {total} {noun}
      </span>
      <span className="nv-inline">
        {page > 1 ? (
          <Link className="nv-btn nv-btn--sm" href={hrefFor(page - 1)} rel="prev">
            Previous
          </Link>
        ) : null}
        {page < pageCount ? (
          <Link className="nv-btn nv-btn--sm" href={hrefFor(page + 1)} rel="next">
            Next
          </Link>
        ) : null}
      </span>
    </div>
  )
}
