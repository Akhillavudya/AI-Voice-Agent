/**
 * The receptionist test panel's backend.
 *
 * This is the *real* agent: the real system prompt built from the business's own
 * `ai_configs` row, the real tool registry, the real `ToolExecutor` with tenant
 * injection and idempotency, and the real repositories over Postgres. A booking made
 * here is a row in `appointments`, and it appears on the calendar. That is the point —
 * a test panel that runs against a fake makes a demo, not a decision.
 *
 * Two honest limits, both surfaced in the UI rather than hidden:
 *
 *   1. The language model is `mockLLM`. `packages/providers/llm` ships a deterministic
 *      receptionist brain and no hosted text implementation — the voice path uses a
 *      realtime speech model instead (MASTER-PLAN 6.3). Everything under the model is
 *      production code; the model itself is the mock until a hosted one is wired.
 *   2. Transfer and voicemail need a live media socket, which a web request does not
 *      have. The escalation port here reports what *would* happen and does not pretend
 *      to connect anyone.
 */

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { ConversationRunner, openCallSession, type AgentDeps } from '@nova/agent'
import { endCall, startCall } from '@nova/core'
import { withTenant } from '@nova/db'
import { llm as llmProvider } from '@nova/providers'
import { resolveBusiness } from '@/lib/business'
import { agentDataDeps, coreDeps } from '@/lib/deps'
import { closeTestSession, findTestSession, openTestSession } from '@/lib/test-session'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), fromNumber: z.string().trim().max(20).optional() }),
  z.object({ action: z.literal('say'), sessionId: z.string().uuid(), text: z.string().trim().min(1).max(500) }),
  z.object({ action: z.literal('end'), sessionId: z.string().uuid() }),
])

/** The number a dashboard test call appears to come from. */
const TEST_CALLER = '+919000000000'

interface TurnTool {
  readonly name: string
  readonly ok: boolean
  readonly summary: string
}

/**
 * Escalation for a test session. It reports the outcome truthfully — "this would have
 * rung your escalation number" — instead of returning `transferring: true` for a
 * transfer that cannot happen over HTTP.
 */
const testEscalation: AgentDeps['escalation'] = {
  async transfer() {
    return { transferring: false, toDescription: null, fallback: 'lead' }
  },
  async voicemail() {
    return {
      recording: false,
      promptToSpeak:
        'On a real call this is where Nova would take a message. The test panel has no recorder.',
    }
  },
  async endCall() {
    /* The route ends the call row itself, once, after the turn. */
  },
}

function summarise(result: { ok: boolean; [key: string]: unknown }): string {
  if (result.ok) {
    const data = result['data']
    if (typeof data === 'object' && data !== null) {
      const record = data as Record<string, unknown>
      const slots = record['slots']
      if (Array.isArray(slots)) return `${slots.length} slots`
      const services = record['services']
      if (Array.isArray(services)) return `${services.length} services`
      const results = record['results']
      if (Array.isArray(results)) return `${results.length} matches`
      if (typeof record['appointment_id'] === 'string') return 'booked'
      if (typeof record['lead_id'] === 'string') return 'lead saved'
    }
    return 'ok'
  }
  const code = result['code']
  return typeof code === 'string' ? code : 'failed'
}

function turnPayload(turn: {
  text: string
  ended: boolean
  endReason: string | null
  toolCalls: readonly { name: string; result: { ok: boolean } }[]
}): { reply: string; ended: boolean; endReason: string | null; tools: TurnTool[] } {
  return {
    reply: turn.text,
    ended: turn.ended,
    endReason: turn.endReason,
    tools: turn.toolCalls.map((call) => ({
      name: call.name,
      ok: call.result.ok,
      summary: summarise(call.result as { ok: boolean }),
    })),
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessSlug: string }> },
): Promise<NextResponse> {
  const { businessSlug } = await params
  const context = await resolveBusiness(businessSlug)
  if (context === null) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'No such business.' } },
      { status: 404 },
    )
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: 'INVALID_INPUT', message: 'That request was not understood.' } },
      { status: 400 },
    )
  }

  /* ------------------------------------------------------------------ start */

  if (parsed.data.action === 'start') {
    const deps: AgentDeps = { ...agentDataDeps(), escalation: testEscalation }

    // A real `calls` row, because tool invocations are foreign-keyed to one and because
    // the owner should be able to open this conversation in the call log afterwards.
    const started = await startCall(coreDeps(), context.businessId, {
      providerCallSid: `dashboard-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      fromNumber: TEST_CALLER,
      toNumber: context.phonePublic ?? TEST_CALLER,
    })

    if (!started.ok) {
      return NextResponse.json(
        { error: { code: started.code, message: started.message } },
        { status: 400 },
      )
    }

    let session
    try {
      session = await openCallSession(deps, {
        businessId: context.businessId,
        callId: started.data.call.id,
        callerPhone: TEST_CALLER,
        now: new Date(),
      })
    } catch (error) {
      return NextResponse.json(
        {
          error: {
            code: 'NOT_CONFIGURED',
            message:
              error instanceof Error && error.message.includes('ai_config')
                ? 'This business has no receptionist configuration yet. Save the settings on this page first.'
                : 'The receptionist could not be started for this business.',
          },
        },
        { status: 409 },
      )
    }

    const runner = new ConversationRunner(deps, llmProvider.mockLLM(), session)
    const turn = await runner.greet()
    const sessionId = openTestSession(context.businessId, started.data.call.id, runner)

    return NextResponse.json({
      sessionId,
      callId: started.data.call.id,
      model: 'mock-receptionist-1',
      ...turnPayload(turn),
    })
  }

  /* -------------------------------------------------------------------- say */

  const entry = findTestSession(parsed.data.sessionId, context.businessId)
  if (entry === null) {
    return NextResponse.json(
      {
        error: {
          code: 'SESSION_EXPIRED',
          message: 'That test conversation timed out. Start a new one.',
        },
      },
      { status: 410 },
    )
  }

  if (parsed.data.action === 'end') {
    closeTestSession(parsed.data.sessionId)
    await endCall(coreDeps(), context.businessId, {
      callId: entry.callId,
      reason: 'dashboard_test_ended',
      state: 'ended',
      resolvedByAi: false,
    })
    return NextResponse.json({ ended: true })
  }

  const turn = await entry.runner.say(parsed.data.text)

  if (turn.ended) {
    closeTestSession(parsed.data.sessionId)
    await endCall(coreDeps(), context.businessId, {
      callId: entry.callId,
      reason: turn.endReason ?? 'dashboard_test',
      state: 'ended',
      resolvedByAi: turn.endReason === 'end_call',
      summary: 'Test conversation from the dashboard.',
    })
    // Mark it so the call log can tell a test apart from a customer.
    await withTenant(context.businessId, async (tx) =>
      tx.call.update({
        where: { id: entry.callId },
        data: { primaryIntent: 'dashboard_test' },
      }),
    )
  }

  return NextResponse.json({ sessionId: parsed.data.sessionId, ...turnPayload(turn) })
}
