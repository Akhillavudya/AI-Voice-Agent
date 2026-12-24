'use server'

/**
 * Staff, their weekly hours, and their time off.
 *
 * A staff schedule narrows business hours and never widens them — the availability
 * algorithm intersects the two — so nothing here needs to check that a stylist's
 * 8pm finish is inside the salon's. It also means an empty schedule is a real
 * decision: it says "this person works whenever the business is open", which is what
 * most single-chair businesses want, so the editor says so rather than demanding rows.
 */

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { wallToInstant } from '@nova/core'
import { withTenant } from '@nova/db'
import {
  actionError,
  actionOk,
  assertManage,
  requireBusiness,
  type ActionResult,
} from '@/lib/business'

const TIME = /^\d{2}:\d{2}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/

const staffSchema = z.object({
  businessSlug: z.string().min(1),
  staffId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(20).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'pick a colour')
    .default('#6366f1'),
  isActive: z.union([z.literal('on'), z.literal('')]).optional(),
})

const idSchema = z.object({
  businessSlug: z.string().min(1),
  staffId: z.string().uuid(),
})

const timeOffSchema = z.object({
  businessSlug: z.string().min(1),
  staffId: z.string().uuid(),
  fromDate: z.string().regex(DATE),
  fromTime: z.string().regex(TIME).default('00:00'),
  toDate: z.string().regex(DATE),
  toTime: z.string().regex(TIME).default('23:59'),
  reason: z.string().trim().max(200).optional(),
})

const timeOffIdSchema = z.object({
  businessSlug: z.string().min(1),
  timeOffId: z.string().uuid(),
  staffId: z.string().uuid(),
})

export async function saveStaffAction(formData: FormData): Promise<ActionResult> {
  const parsed = staffSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return actionError('Give the person a name and a valid colour.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const data = {
    name: parsed.data.name,
    email: parsed.data.email === undefined || parsed.data.email.length === 0 ? null : parsed.data.email,
    phone: parsed.data.phone === undefined || parsed.data.phone.length === 0 ? null : parsed.data.phone,
    color: parsed.data.color,
    isActive: parsed.data.isActive === 'on',
  }

  await withTenant(context.businessId, async (tx) => {
    if (parsed.data.staffId === undefined) {
      await tx.staff.create({ data: { ...data, businessId: context.businessId } })
    } else {
      await tx.staff.update({ where: { id: parsed.data.staffId }, data })
    }
  })

  revalidatePath(`/app/${context.slug}/staff`)
  return actionOk(parsed.data.staffId === undefined ? 'Staff member added.' : 'Saved.')
}

/** Soft delete, for the same reason services are soft-deleted: past appointments. */
export async function deleteStaffAction(formData: FormData): Promise<void> {
  const parsed = idSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  await withTenant(context.businessId, async (tx) =>
    tx.staff.updateMany({
      where: { id: parsed.data.staffId, deletedAt: null },
      data: { deletedAt: new Date(), isActive: false },
    }),
  )

  revalidatePath(`/app/${context.slug}/staff`)
}

/**
 * The whole week, in one submit.
 *
 * Rows are replaced rather than diffed: the form posts seven days of on/off plus
 * start and end, and reconstructing that as a series of inserts, updates and deletes
 * would be more code and more ways to leave a stale Wednesday behind.
 */
export async function saveScheduleAction(formData: FormData): Promise<ActionResult> {
  const businessSlug = String(formData.get('businessSlug') ?? '')
  const staffId = String(formData.get('staffId') ?? '')
  if (businessSlug.length === 0 || staffId.length === 0) {
    return actionError('That schedule did not save.')
  }

  const context = await requireBusiness(businessSlug)
  assertManage(context)

  const rows: { weekday: number; startsAt: Date; endsAt: Date }[] = []
  for (let weekday = 0; weekday < 7; weekday += 1) {
    if (formData.get(`open-${weekday}`) !== 'on') continue
    const start = String(formData.get(`start-${weekday}`) ?? '')
    const end = String(formData.get(`end-${weekday}`) ?? '')
    if (!TIME.test(start) || !TIME.test(end)) {
      return actionError(`Check the times on day ${weekday + 1}.`)
    }
    if (end <= start) {
      return actionError('A finish time has to be after its start time.')
    }
    // A `time` column carries no date. Prisma wants a Date, and only the clock is read.
    rows.push({
      weekday,
      startsAt: new Date(`1970-01-01T${start}:00Z`),
      endsAt: new Date(`1970-01-01T${end}:00Z`),
    })
  }

  await withTenant(context.businessId, async (tx) => {
    await tx.staffSchedule.deleteMany({ where: { staffId } })
    if (rows.length > 0) {
      await tx.staffSchedule.createMany({
        data: rows.map((row) => ({ ...row, staffId, businessId: context.businessId })),
      })
    }
  })

  revalidatePath(`/app/${context.slug}/staff/${staffId}`)
  return actionOk(
    rows.length === 0
      ? 'Cleared. This person is now available whenever the business is open.'
      : 'Weekly hours saved.',
  )
}

export async function addTimeOffAction(formData: FormData): Promise<ActionResult> {
  const parsed = timeOffSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return actionError('Pick a start and an end date.')

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  const startsAt = wallToInstant(context.timeZone, parsed.data.fromDate, parsed.data.fromTime)
  const endsAt = wallToInstant(context.timeZone, parsed.data.toDate, parsed.data.toTime)
  if (endsAt <= startsAt) return actionError('Time off has to end after it starts.')

  await withTenant(context.businessId, async (tx) =>
    tx.staffTimeOff.create({
      data: {
        businessId: context.businessId,
        staffId: parsed.data.staffId,
        startsAt,
        endsAt,
        reason:
          parsed.data.reason === undefined || parsed.data.reason.length === 0
            ? null
            : parsed.data.reason,
      },
    }),
  )

  revalidatePath(`/app/${context.slug}/staff/${parsed.data.staffId}`)
  return actionOk('Time off added. Nova will stop offering those hours.')
}

export async function deleteTimeOffAction(formData: FormData): Promise<void> {
  const parsed = timeOffIdSchema.safeParse(Object.fromEntries(formData.entries()))
  if (!parsed.success) return

  const context = await requireBusiness(parsed.data.businessSlug)
  assertManage(context)

  await withTenant(context.businessId, async (tx) =>
    tx.staffTimeOff.deleteMany({ where: { id: parsed.data.timeOffId } }),
  )

  revalidatePath(`/app/${context.slug}/staff/${parsed.data.staffId}`)
}
