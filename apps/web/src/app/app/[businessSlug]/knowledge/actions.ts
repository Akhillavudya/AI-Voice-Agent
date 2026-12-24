'use server'

/**
 * The knowledge base: the answers Nova is allowed to give to questions that are not
 * about prices, times or availability. Parking, insurance, walk-in policy, the
 * ladies-only hour.
 *
 * Everything the agent says about the business comes from a tool result, and this is
 * the tool that answers "do you have parking?". An entry that is not here is a
 * question Nova will say it cannot answer — which is the correct behaviour and the
 * reason this page matters.
 *
 * The `embedding` column is left alone. Embedding an entry is a job, not a page load
 * (Phase 6), and `search_knowledge` falls back to trigram matching until then.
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

const schema = z
  .object({
    businessSlug: z.string().min(1),
    entryId: z.string().uuid().optional(),
    kind: z.enum(['faq', 'policy', 'note']),
    question: z.string().trim().max(300).optional(),
    answer: z.string().trim().min(1).max(2000),
    isActive: z.union([z.literal('on'), z.literal('')]).optional(),
  })
  .refine(
    (value) => value.kind !== 'faq' || (value.question !== undefined && value.question.length > 0),
    { message: 'A question is required for an FAQ.', path: ['question'] },
  )

const idSchema = z.object({
  businessSlug: z.string().min(1),
  entryId: z.string().uuid(),
})

export async function saveKnowledgeAction(formData: FormData): Promise<ActionResult> {
  const parsed = schema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? 'That entry did not save.')
  }

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const data = {
    kind: parsed.data.kind,
    question:
      parsed.data.question === undefined || parsed.data.question.length === 0
        ? null
        : parsed.data.question,
    answer: parsed.data.answer,
    isActive: parsed.data.isActive === 'on',
  }

  await withTenant(context.businessId, async (tx) => {
    if (parsed.data.entryId === undefined) {
      await tx.knowledgeEntry.create({ data: { ...data, businessId: context.businessId } })
    } else {
      await tx.knowledgeEntry.update({ where: { id: parsed.data.entryId }, data })
    }
  })

  revalidatePath(`/app/${context.slug}/knowledge`)
  return actionOk(parsed.data.entryId === undefined ? 'Answer added.' : 'Answer saved.')
}

/** A hard delete. Nothing references a knowledge entry, so there is no history to keep. */
export async function deleteKnowledgeAction(formData: FormData): Promise<void> {
  const parsed = idSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  await withTenant(context.businessId, async (tx) =>
    tx.knowledgeEntry.deleteMany({ where: { id: parsed.data.entryId } }),
  )

  revalidatePath(`/app/${context.slug}/knowledge`)
}

/** Seeds the industry's starter questions. Offered once, when the list is empty. */
export async function seedKnowledgeAction(formData: FormData): Promise<void> {
  const businessSlug = String(formData.get('businessSlug') ?? '')
  if (businessSlug.length === 0) return

  const context = await requireBusiness(businessSlug)
  assertManage(context)

  const { industryOr } = await import('@/lib/industries')
  const industry = industryOr(context.industry)
  if (industry.faqs.length === 0) return

  await withTenant(context.businessId, async (tx) => {
    const existing = await tx.knowledgeEntry.count()
    if (existing > 0) return
    await tx.knowledgeEntry.createMany({
      data: industry.faqs.map((faq) => ({
        businessId: context.businessId,
        kind: 'faq' as const,
        question: faq.question,
        answer: faq.answer,
        isActive: true,
      })),
    })
  })

  revalidatePath(`/app/${context.slug}/knowledge`)
}
