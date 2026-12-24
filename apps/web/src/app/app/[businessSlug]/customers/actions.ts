'use server'

/**
 * Customer edits. Name, email, notes and tags — the things a person types after a
 * call, which the agent will read back on the next one.
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { withTenant } from '@nova/db'
import {
  actionError,
  actionOk,
  assertManage,
  requireBusiness,
  type ActionResult,
} from '@/lib/business'

const schema = z.object({
  businessSlug: z.string().min(1),
  customerId: z.string().uuid(),
  name: z.string().trim().max(120),
  email: z.string().trim().max(160),
  notes: z.string().trim().max(2000),
  /** Comma-separated in the form; an array in the column. */
  tags: z.string().trim().max(300),
})

export async function saveCustomerAction(formData: FormData): Promise<ActionResult> {
  const parsed = schema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return actionError('Those details did not save. Check the lengths.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const email = parsed.data.email.length === 0 ? null : parsed.data.email
  if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return actionError('That email address is not valid.', 'email')
  }

  const tags = [
    ...new Set(
      parsed.data.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0)
        .slice(0, 12),
    ),
  ]

  const updated = await withTenant(context.businessId, async (tx) =>
    tx.customer.updateMany({
      // `erasedAt: null` is the guard: a customer who exercised their right to erasure
      // must not be quietly re-populated by someone typing their name back in.
      where: { id: parsed.data.customerId, erasedAt: null },
      data: {
        name: parsed.data.name.length === 0 ? null : parsed.data.name,
        email,
        notes: parsed.data.notes.length === 0 ? null : parsed.data.notes,
        tags,
      },
    }),
  )

  if (updated.count === 0) {
    return actionError('That customer no longer exists, or their data has been erased.')
  }

  revalidatePath(`/app/${context.slug}/customers/${parsed.data.customerId}`)
  return actionOk('Saved.')
}
