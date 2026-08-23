/**
 * `create_lead` — MASTER-PLAN 5.2, and the second half of the failure ladder at 5.7
 * level 2: when the booking system is broken, the agent takes a number instead.
 *
 * A lead is the fallback that turns a failed call into a callable one, so this module
 * is deliberately hard to make fail. It does not require a customer record, does not
 * require an email, and does not require the call to have gone well.
 */

import { NotFoundError } from './errors'
import { assertE164 } from './phone'
import type {
  AuditRepository,
  Clock,
  CustomerRepository,
  LeadRepository,
  LeadRow,
  LeadStatus,
} from './ports'
import { attempt, type Result } from './result'

export type LeadDeps = {
  readonly leads: LeadRepository
  readonly customers: CustomerRepository
  readonly audit: AuditRepository
  readonly clock: Clock
}

/**
 * How long a lead from the same number counts as "the same enquiry".
 *
 * A caller who rings back twenty minutes later because the line dropped should not
 * appear on the owner's dashboard as two people wanting the same haircut. Long enough
 * to cover a redial, short enough that a genuine second enquiry the next morning is its
 * own row.
 */
export const LEAD_DEDUPE_WINDOW_MS = 60 * 60 * 1000

export interface CreateLeadInput {
  readonly name: string
  readonly phone: string
  readonly interest: string
  readonly preferredTime?: string | null
  readonly notes?: string | null
  readonly callId?: string | null
  readonly source?: string
  readonly valueMinor?: number | null
}

export interface CreateLeadData {
  readonly lead: LeadRow
  /** True when an existing recent lead was returned instead of a new row. */
  readonly deduplicated: boolean
}

export async function createLead(
  deps: Pick<LeadDeps, 'leads' | 'customers' | 'audit' | 'clock'>,
  businessId: string,
  input: CreateLeadInput,
): Promise<Result<CreateLeadData>> {
  return attempt(async () => {
    const phone = assertE164('phone', input.phone)
    const now = deps.clock.now()

    const recent = await deps.leads.findRecentByPhone(
      businessId,
      phone,
      new Date(now.getTime() - LEAD_DEDUPE_WINDOW_MS),
    )
    // Only deduplicate an *untouched* lead. Once someone on the team has picked it up,
    // a second call is new information and deserves its own row.
    if (recent !== null && recent.status === 'new') {
      return { lead: recent, deduplicated: true }
    }

    // Link the lead to a customer record when the number is already known, so the
    // dashboard can show "this is an existing customer" rather than treating a regular
    // as a cold enquiry.
    const customer = await deps.customers.findByPhone(businessId, phone)

    const lead = await deps.leads.insert(businessId, {
      name: input.name,
      phone,
      interest: input.interest,
      callId: input.callId ?? null,
      customerId: customer?.id ?? null,
      preferredTime: input.preferredTime ?? null,
      notes: input.notes ?? null,
      source: input.source ?? 'ai_call',
      valueMinor: input.valueMinor ?? null,
    })

    await deps.audit.record(businessId, {
      action: 'lead.created',
      entity: 'lead',
      entityId: lead.id,
      actorUserId: null,
      after: { id: lead.id, phone: lead.phone, interest: lead.interest, callId: lead.callId },
    })

    return { lead, deduplicated: false }
  })
}

export async function updateLeadStatus(
  deps: Pick<LeadDeps, 'leads' | 'audit'>,
  businessId: string,
  leadId: string,
  status: LeadStatus,
  actorUserId: string | null = null,
): Promise<Result<LeadRow>> {
  return attempt(async () => {
    const existing = await deps.leads.findById(businessId, leadId)
    if (existing === null) throw new NotFoundError('lead', leadId)

    const updated = await deps.leads.updateStatus(businessId, leadId, status)
    await deps.audit.record(businessId, {
      action: 'lead.status_changed',
      entity: 'lead',
      entityId: leadId,
      actorUserId,
      before: { status: existing.status },
      after: { status: updated.status },
    })
    return updated
  })
}
