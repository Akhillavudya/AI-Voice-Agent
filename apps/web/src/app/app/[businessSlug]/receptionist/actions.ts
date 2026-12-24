'use server'

/**
 * The receptionist's configuration. Everything the system prompt is assembled from
 * (MASTER-PLAN 5.6) lives in one `ai_configs` row, and this is the only writer.
 *
 * Two rules are enforced before the write, not after:
 *
 *   1. The greeting must contain an AI disclosure. The database has a CHECK for this,
 *      but a constraint violation reaches the owner as an opaque error, so the same
 *      list is checked here and explained in their own words.
 *   2. Custom instructions are length-capped and sanitised by `@nova/agent`, because
 *      they are free text a customer controls that lands inside the system prompt.
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { MAX_CUSTOM_INSTRUCTION_CHARS, sanitiseCustomInstructions } from '@nova/agent'
import { assertE164 } from '@nova/core'
import { withTenant } from '@nova/db'
import {
  actionError,
  actionOk,
  assertManage,
  requireBusiness,
  type ActionResult,
} from '@/lib/business'
import { DISCLOSURE_HELP, hasDisclosure } from '@/lib/compliance'

const schema = z.object({
  businessSlug: z.string().min(1),
  agentName: z.string().trim().min(1).max(40),
  greetingTemplate: z.string().trim().min(10).max(400),
  persona: z.enum(['friendly', 'professional', 'luxury', 'casual', 'concise']),
  voiceId: z.string().trim().min(1).max(40),
  language: z.string().trim().min(2).max(12),
  speakingRate: z.coerce.number().min(0.5).max(2),
  maxResponseWords: z.coerce.number().int().min(10).max(120),
  allowBooking: z.union([z.literal('on'), z.literal('')]).optional(),
  allowCancel: z.union([z.literal('on'), z.literal('')]).optional(),
  allowReschedule: z.union([z.literal('on'), z.literal('')]).optional(),
  escalationNumber: z.string().trim().max(20).optional(),
  voicemailMessage: z.string().trim().min(10).max(400),
  customInstructions: z.string().trim().max(4000).optional(),
  slotGranularityMin: z.coerce.number().int().refine((n) => [5, 10, 15, 20, 30, 60].includes(n), {
    message: 'Slot spacing has to be 5, 10, 15, 20, 30 or 60 minutes.',
  }),
  minNoticeMinutes: z.coerce.number().int().min(0).max(10_080),
  maxAdvanceDays: z.coerce.number().int().min(1).max(365),
})

export async function saveAiConfigAction(formData: FormData): Promise<ActionResult> {
  const parsed = schema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return actionError(issue?.message ?? 'Those settings did not save.', issue?.path[0]?.toString())
  }

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  if (!hasDisclosure(parsed.data.greetingTemplate)) {
    return actionError(DISCLOSURE_HELP, 'greetingTemplate')
  }

  let escalationNumber: string | null = null
  if (parsed.data.escalationNumber !== undefined && parsed.data.escalationNumber.length > 0) {
    try {
      const raw = parsed.data.escalationNumber.replace(/[^\d+]/g, '')
      escalationNumber = assertE164(
        'escalationNumber',
        raw.startsWith('+') ? raw : `+91${raw.replace(/^0+/, '')}`,
      )
    } catch {
      return actionError('That transfer number is not a valid phone number.', 'escalationNumber')
    }
  }

  const custom =
    parsed.data.customInstructions === undefined || parsed.data.customInstructions.length === 0
      ? null
      : sanitiseCustomInstructions(parsed.data.customInstructions)

  const data = {
    agentName: parsed.data.agentName,
    greetingTemplate: parsed.data.greetingTemplate,
    persona: parsed.data.persona,
    voiceId: parsed.data.voiceId,
    language: parsed.data.language,
    speakingRate: parsed.data.speakingRate,
    maxResponseWords: parsed.data.maxResponseWords,
    allowBooking: parsed.data.allowBooking === 'on',
    allowCancel: parsed.data.allowCancel === 'on',
    allowReschedule: parsed.data.allowReschedule === 'on',
    escalationNumber,
    voicemailMessage: parsed.data.voicemailMessage,
    customInstructions: custom,
    slotGranularityMin: parsed.data.slotGranularityMin,
    minNoticeMinutes: parsed.data.minNoticeMinutes,
    maxAdvanceDays: parsed.data.maxAdvanceDays,
  }

  await withTenant(context.businessId, async (tx) =>
    tx.aiConfig.upsert({
      where: { businessId: context.businessId },
      create: { ...data, businessId: context.businessId },
      update: data,
    }),
  )

  revalidatePath(`/app/${context.slug}/receptionist`)
  return actionOk(
    custom !== null && custom.length < (parsed.data.customInstructions?.length ?? 0)
      ? `Saved. Your extra instructions were trimmed to ${MAX_CUSTOM_INSTRUCTION_CHARS} characters.`
      : 'Saved. The next call uses these settings.',
  )
}
