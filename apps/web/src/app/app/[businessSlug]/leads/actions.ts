'use server'

/**
 * Lead board mutations. Status changes go through `@nova/core` so that every move is
 * written to the audit log with who moved it — a lead that quietly becomes "lost" is
 * the kind of thing an owner asks about a month later.
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { updateLeadStatus } from '@nova/core'
import { withTenant } from '@nova/db'
import {
  actionError,
  actionOk,
  assertManage,
  requireBusiness,
  type ActionResult,
} from '@/lib/business'
import { coreDeps } from '@/lib/deps'

const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'converted', 'lost'] as const

const moveSchema = z.object({
  businessSlug: z.string().min(1),
  leadId: z.string().uuid(),
  status: z.enum(LEAD_STATUSES),
})

const noteSchema = z.object({
  businessSlug: z.string().min(1),
  leadId: z.string().uuid(),
  notes: z.string().trim().max(2000),
})

export async function moveLeadAction(formData: FormData): Promise<ActionResult> {
  const parsed = moveSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return actionError('That is not a column we know about.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const result = await updateLeadStatus(
    coreDeps(),
    context.businessId,
    parsed.data.leadId,
    parsed.data.status,
    context.userId,
  )

  if (!result.ok) {
    return actionError(
      result.code === 'NOT_FOUND' ? 'That lead no longer exists.' : result.message,
    )
  }

  revalidatePath(`/app/${context.slug}/leads`)
  return actionOk('Lead moved.')
}

export async function saveLeadNotesAction(formData: FormData): Promise<ActionResult> {
  const parsed = noteSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return actionError('Those notes are too long to save.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const updated = await withTenant(context.businessId, async (tx) =>
    tx.lead.updateMany({
      where: { id: parsed.data.leadId, erasedAt: null },
      data: { notes: parsed.data.notes.length === 0 ? null : parsed.data.notes },
    }),
  )

  if (updated.count === 0) return actionError('That lead no longer exists.')

  revalidatePath(`/app/${context.slug}/leads`)
  return actionOk('Notes saved.')
}
