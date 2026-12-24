'use client'

/**
 * The lead kanban. Five columns, drag a card between them, and a select on every card
 * so the same move works from a keyboard and on a phone where dragging across a
 * horizontally scrolling board is unpleasant.
 *
 * Optimistic: the card jumps to the new column immediately and rolls back with a
 * message if the server refuses. A board that waits a round trip before moving feels
 * broken, and the failure here is rare and recoverable.
 */

import { useOptimistic, useState, useTransition, type DragEvent } from 'react'
import type { ActionResult } from '@/lib/business'

export const LEAD_COLUMNS = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'qualified', label: 'Qualified' },
  { value: 'converted', label: 'Won' },
  { value: 'lost', label: 'Lost' },
] as const

export interface BoardLead {
  readonly id: string
  readonly name: string
  readonly phone: string
  readonly interest: string
  readonly status: string
  readonly when: string
  readonly preferredTime: string | null
  readonly callHref: string | null
}

export function LeadBoard({
  businessSlug,
  leads,
  canEdit,
  move,
}: {
  businessSlug: string
  leads: readonly BoardLead[]
  canEdit: boolean
  move: (formData: FormData) => Promise<ActionResult>
}) {
  const [error, setError] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [, startTransition] = useTransition()
  const [optimistic, applyOptimistic] = useOptimistic(
    leads,
    (current: readonly BoardLead[], patch: { id: string; status: string }) =>
      current.map((lead) => (lead.id === patch.id ? { ...lead, status: patch.status } : lead)),
  )

  const submit = (leadId: string, status: string): void => {
    if (!canEdit) return
    const formData = new FormData()
    formData.set('businessSlug', businessSlug)
    formData.set('leadId', leadId)
    formData.set('status', status)

    startTransition(async () => {
      applyOptimistic({ id: leadId, status })
      const result = await move(formData)
      setError(result.ok ? null : result.message)
    })
  }

  const onDrop = (status: string) => (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setOver(null)
    const leadId = event.dataTransfer.getData('text/nova-lead')
    if (leadId.length === 0) return
    const lead = optimistic.find((candidate) => candidate.id === leadId)
    if (lead === undefined || lead.status === status) return
    submit(leadId, status)
  }

  return (
    <div>
      {error === null ? null : (
        <div className="nv-alert nv-alert--error" role="alert">
          <div>{error}</div>
        </div>
      )}

      <div className="nv-kanban">
        {LEAD_COLUMNS.map((column) => {
          const inColumn = optimistic.filter((lead) => lead.status === column.value)
          return (
            <div
              className="nv-kanban__col"
              key={column.value}
              {...(over === column.value ? { 'data-dropping': 'true' } : {})}
              onDragOver={(event) => {
                if (!canEdit) return
                event.preventDefault()
                setOver(column.value)
              }}
              onDragLeave={() =>
                setOver((current) => (current === column.value ? null : current))
              }
              onDrop={onDrop(column.value)}
            >
              <h3 className="nv-kanban__head">
                {column.label}
                <span className="nv-num">{inColumn.length}</span>
              </h3>

              {inColumn.length === 0 ? (
                <p className="nv-small nv-muted" style={{ padding: 'var(--sp-3)' }}>
                  {column.value === 'new'
                    ? 'New enquiries land here when Nova captures one.'
                    : 'Nothing here yet.'}
                </p>
              ) : (
                inColumn.map((lead) => (
                  <div
                    className="nv-leadcard"
                    key={lead.id}
                    draggable={canEdit}
                    onDragStart={(event) => {
                      event.dataTransfer.setData('text/nova-lead', lead.id)
                      event.dataTransfer.effectAllowed = 'move'
                    }}
                  >
                    <strong>{lead.name}</strong>
                    <span>{lead.interest}</span>
                    <span>{lead.phone}</span>
                    {lead.preferredTime === null ? null : (
                      <span>prefers {lead.preferredTime}</span>
                    )}
                    <span>{lead.when}</span>

                    {canEdit ? (
                      <>
                        <label className="nv-visually-hidden" htmlFor={`move-${lead.id}`}>
                          Move {lead.name} to another stage
                        </label>
                        <select
                          className="nv-select"
                          id={`move-${lead.id}`}
                          value={lead.status}
                          onChange={(event) => submit(lead.id, event.target.value)}
                          style={{ minHeight: 32, marginTop: 4 }}
                        >
                          {LEAD_COLUMNS.map((option) => (
                            <option value={option.value} key={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </>
                    ) : null}

                    {lead.callHref === null ? null : (
                      <a className="nv-small" href={lead.callHref}>
                        Listen to the call
                      </a>
                    )}
                  </div>
                ))
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
