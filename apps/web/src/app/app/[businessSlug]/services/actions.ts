'use server'

/**
 * Services: what the business sells, how long it takes, and what it costs. This is the
 * table the agent quotes from, and it is the only place a price may come from — so
 * validation here is not politeness, it is the thing that stops a caller being told a
 * number nobody agreed to.
 *
 * Prices arrive from the form in rupees, because that is what an owner types, and are
 * stored in paise (CLAUDE.md #8). The conversion happens once, here.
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

const upsertSchema = z.object({
  businessSlug: z.string().min(1),
  serviceId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  /** Rupees, as typed. Two decimal places at most. */
  price: z.coerce.number().min(0).max(10_000_000),
  durationMin: z.coerce.number().int().min(5).max(600),
  bufferBeforeMin: z.coerce.number().int().min(0).max(240).default(0),
  bufferAfterMin: z.coerce.number().int().min(0).max(240).default(0),
  isActive: z.union([z.literal('on'), z.literal('')]).optional(),
  staffIds: z.array(z.string().uuid()).default([]),
})

const idSchema = z.object({
  businessSlug: z.string().min(1),
  serviceId: z.string().uuid(),
})

function payload(formData: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of formData.entries()) {
    if (typeof value !== 'string') continue
    if (key === 'staffIds') {
      const list = (out['staffIds'] as string[] | undefined) ?? []
      list.push(value)
      out['staffIds'] = list
      continue
    }
    out[key] = value
  }
  return out
}

export async function saveServiceAction(formData: FormData): Promise<ActionResult> {
  const parsed = upsertSchema.safeParse(payload(formData))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return actionError(
      issue === undefined ? 'That service did not save.' : `${issue.path.join('.')}: ${issue.message}`,
    )
  }

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const priceMinor = Math.round(parsed.data.price * 100)
  const data = {
    name: parsed.data.name,
    description: parsed.data.description === undefined || parsed.data.description.length === 0
      ? null
      : parsed.data.description,
    priceMinor,
    durationMin: parsed.data.durationMin,
    bufferBeforeMin: parsed.data.bufferBeforeMin,
    bufferAfterMin: parsed.data.bufferAfterMin,
    isActive: parsed.data.isActive === 'on',
    currency: context.currency,
  }

  await withTenant(context.businessId, async (tx) => {
    const serviceId =
      parsed.data.serviceId === undefined
        ? (await tx.service.create({ data: { ...data, businessId: context.businessId } })).id
        : (
            await tx.service.update({
              where: { id: parsed.data.serviceId },
              data,
            })
          ).id

    // Who can perform it. Replaced wholesale rather than diffed: the form always posts
    // the complete list, and a diff would silently keep a staff member the owner
    // unticked in another tab.
    await tx.serviceStaff.deleteMany({ where: { serviceId } })
    if (parsed.data.staffIds.length > 0) {
      await tx.serviceStaff.createMany({
        data: parsed.data.staffIds.map((staffId) => ({ serviceId, staffId })),
        skipDuplicates: true,
      })
    }
  })

  revalidatePath(`/app/${context.slug}/services`)
  return actionOk(parsed.data.serviceId === undefined ? 'Service added.' : 'Service saved.')
}

/**
 * Soft delete. The row stays because appointments reference it and a completed
 * booking must keep its service name and price for ever; `deleted_at` takes it out of
 * the catalogue so the agent stops offering it.
 */
export async function deleteServiceAction(formData: FormData): Promise<void> {
  const parsed = idSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  await withTenant(context.businessId, async (tx) =>
    tx.service.updateMany({
      where: { id: parsed.data.serviceId, deletedAt: null },
      data: { deletedAt: new Date(), isActive: false },
    }),
  )

  revalidatePath(`/app/${context.slug}/services`)
}
