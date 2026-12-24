/**
 * "Call my phone." Rings the owner's own number so they hear the receptionist before a
 * customer does. Owner and manager roles only — this places a real call and costs real
 * money.
 */

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { assertE164 } from '@nova/core'
import { withTenant } from '@nova/db'
import { canManage, resolveBusiness } from '@/lib/business'
import { placeTestCall } from '@/lib/test-call'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const bodySchema = z.object({ to: z.string().trim().min(6).max(20) })

export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessSlug: string }> },
): Promise<NextResponse> {
  const { businessSlug } = await params
  const context = await resolveBusiness(businessSlug)
  if (context === null || !canManage(context.role)) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'No such business.' } },
      { status: 404 },
    )
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: 'INVALID_INPUT', message: 'Enter the number to ring.' } },
      { status: 400 },
    )
  }

  let to: string
  try {
    const raw = parsed.data.to.replace(/[^\d+]/g, '')
    to = assertE164('to', raw.startsWith('+') ? raw : `+91${raw.replace(/^0+/, '')}`)
  } catch {
    return NextResponse.json(
      { error: { code: 'INVALID_INPUT', message: 'That is not a valid phone number.' } },
      { status: 400 },
    )
  }

  // The caller id is the business's own Nova number, so the owner's phone shows the
  // number their customers dial rather than an unknown one.
  const number = await withTenant(context.businessId, async (tx) =>
    tx.phoneNumber.findFirst({
      where: { status: 'active' },
      orderBy: { createdAt: 'asc' },
      select: { e164: true },
    }),
  )

  const result = await placeTestCall({ to, callerId: number?.e164 ?? null })
  const status = result.kind === 'failed' ? 502 : result.kind === 'unconfigured' ? 409 : 200
  return NextResponse.json(result, { status })
}
