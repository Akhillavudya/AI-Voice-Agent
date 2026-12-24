/**
 * A complete, callable tenant in Postgres.
 *
 * Complete matters: a business with no `ai_config` has no prompt, a service with no
 * `service_staff` row has nobody to book with, and a number with no `phone_numbers` row
 * cannot be dialled. Half a tenant fails in a way that looks like a bug in the media
 * server, and hunting that down once is enough.
 */

import { randomUUID } from 'node:crypto'
import { prisma, withTenant } from '@nova/db'

export interface CallableTenant {
  readonly businessId: string
  readonly slug: string
  readonly e164: string
  readonly serviceId: string
  readonly staffId: string
  readonly callerPhone: string
}

let counter = 0

function time(value: string): Date {
  return new Date(`1970-01-01T${value}:00.000Z`)
}

export async function createCallableTenant(label = 'voice'): Promise<CallableTenant> {
  const businessId = randomUUID()
  counter += 1
  const suffix = `${Date.now().toString(36)}${counter}`
  // Globally unique: `phone_numbers.e164` has a unique index precisely so the answer
  // webhook is unambiguous, and a test that reuses a number would collide with itself.
  const e164 = `+9136000${String(counter).padStart(5, '0')}`
  const callerPhone = `+9198000${String(counter).padStart(5, '0')}`

  await withTenant(businessId, async (tx) => {
    await tx.business.create({
      data: {
        id: businessId,
        name: `Voice Test ${label} ${suffix}`,
        slug: `voice-test-${suffix}`,
        industry: 'gym',
        timezone: 'Asia/Kolkata',
        status: 'active',
        phonePublic: e164,
      },
    })

    await tx.aiConfig.create({
      data: {
        businessId,
        agentName: 'Nova',
        // The CHECK constraint refuses a greeting with no AI disclosure. COMPLIANCE §2.
        greetingTemplate:
          "Thanks for calling {business_name}, this is Nova, an AI assistant. How can I help?",
        persona: 'friendly',
        voiceId: 'marin',
        language: 'en-IN',
        // A fast speaker. Outbound audio is paced in real time, so a test that waits for
        // each utterance to finish waits for exactly as long as it takes to say it.
        speakingRate: 2,
        maxResponseWords: 45,
        voicemailMessage: 'Please leave your name and number after the tone.',
        escalationNumber: '+919000000001',
        minNoticeMinutes: 60,
        slotGranularityMin: 30,
        maxAdvanceDays: 60,
      },
    })

    const service = await tx.service.create({
      data: {
        businessId,
        name: 'Personal Training Session',
        description: 'One-to-one strength session with a trainer.',
        priceMinor: 120_000,
        durationMin: 60,
        isActive: true,
      },
    })

    const staff = await tx.staff.create({ data: { businessId, name: 'Ritu Sharma' } })
    await tx.serviceStaff.create({ data: { serviceId: service.id, staffId: staff.id } })

    // Open every day, wide, so a test never fails because it ran on a Sunday.
    for (let weekday = 0; weekday < 7; weekday += 1) {
      await tx.businessHours.create({
        data: { businessId, weekday, opensAt: time('06:00'), closesAt: time('21:00') },
      })
      await tx.staffSchedule.create({
        data: {
          businessId,
          staffId: staff.id,
          weekday,
          startsAt: time('06:00'),
          endsAt: time('21:00'),
        },
      })
    }

    await tx.phoneNumber.create({
      data: { businessId, provider: 'mock', e164, status: 'active' },
    })

    await tx.spendGuard.create({
      data: { businessId, dailyMinuteCap: 10_000, dailyCostCapMinor: 10_000_000 },
    })

    await tx.knowledgeEntry.create({
      data: {
        businessId,
        kind: 'faq',
        question: 'Do you have parking?',
        answer: 'Yes, there is free parking behind the building.',
      },
    })

    return null
  })

  return {
    businessId,
    slug: `voice-test-${suffix}`,
    e164,
    serviceId: (await firstServiceId(businessId)) ?? '',
    staffId: (await firstStaffId(businessId)) ?? '',
    callerPhone,
  }
}

async function firstServiceId(businessId: string): Promise<string | null> {
  return withTenant(businessId, async (tx) => {
    const row = await tx.service.findFirst({ where: { businessId }, select: { id: true } })
    return row?.id ?? null
  })
}

async function firstStaffId(businessId: string): Promise<string | null> {
  return withTenant(businessId, async (tx) => {
    const row = await tx.staff.findFirst({ where: { businessId }, select: { id: true } })
    return row?.id ?? null
  })
}

export async function dropTenant(businessId: string): Promise<void> {
  await withTenant(businessId, async (tx) => {
    await tx.business.deleteMany({ where: { id: businessId } })
  })
}

/* ------------------------------------------------------------------ reads */

export async function appointmentsFor(businessId: string): Promise<
  { id: string; startsAt: Date; status: string; serviceId: string; customerId: string }[]
> {
  return withTenant(businessId, async (tx) =>
    tx.appointment.findMany({
      where: { businessId },
      select: { id: true, startsAt: true, status: true, serviceId: true, customerId: true },
      orderBy: { startsAt: 'asc' },
    }),
  )
}

export async function transcriptFor(
  businessId: string,
  callId: string,
): Promise<{ seq: number; role: string; text: string; turnLatencyMs: number | null }[]> {
  return withTenant(businessId, async (tx) =>
    tx.transcriptSegment.findMany({
      where: { businessId, callId },
      select: { seq: true, role: true, text: true, turnLatencyMs: true },
      orderBy: { seq: 'asc' },
    }),
  )
}

export async function callRow(
  businessId: string,
  callId: string,
): Promise<{
  state: string
  endReason: string | null
  endedAt: Date | null
  durationSec: number | null
  transferred: boolean
} | null> {
  return withTenant(businessId, async (tx) =>
    tx.call.findFirst({
      where: { id: callId },
      select: {
        state: true,
        endReason: true,
        endedAt: true,
        durationSec: true,
        transferred: true,
      },
    }),
  )
}

export async function toolInvocationsFor(
  businessId: string,
  callId: string,
): Promise<{ name: string; status: string; durationMs: number }[]> {
  return withTenant(businessId, async (tx) =>
    tx.toolInvocation.findMany({
      where: { businessId, callId },
      select: { name: true, status: true, durationMs: true },
      orderBy: { turnSeq: 'asc' },
    }),
  )
}

export async function customersFor(
  businessId: string,
): Promise<{ name: string | null; phone: string }[]> {
  return withTenant(businessId, async (tx) =>
    tx.customer.findMany({ where: { businessId }, select: { name: true, phone: true } }),
  )
}

export async function disconnect(): Promise<void> {
  await prisma.$disconnect()
}
