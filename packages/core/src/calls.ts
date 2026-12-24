/**
 * Call lifecycle — MASTER-PLAN 3.3.
 *
 * The state machine and, more importantly, the two things that keep it honest:
 *
 *   - `touchCall` stamps `last_activity_at` on every turn, because that column is the
 *     only input the watchdog has.
 *   - `closeStaleCalls` is the watchdog. "Never let a Call row sit at `active` forever —
 *     it corrupts every analytics number you have."
 *
 * A call that never reaches a terminal state is not a cosmetic problem. Average call
 * duration, resolution rate, and the minute counter the spend guard reads are all
 * computed from `ended_at`, so one stuck row quietly poisons the dashboard and the
 * billing at the same time.
 */

import { InvalidInputError, NotFoundError } from './errors'
import { assertE164 } from './phone'
import {
  TERMINAL_CALL_STATES,
  type CallRepository,
  type CallRow,
  type CallState,
  type Clock,
} from './ports'
import type { AuditRepository, HoldRepository } from './ports'
import { releaseHoldsForCall } from './holds'
import { attempt, type Result } from './result'

/** MASTER-PLAN 3.3: "closes any call in a non-terminal state with no activity for 90 s". */
export const CALL_WATCHDOG_IDLE_MS = 90_000

/** MASTER-PLAN 6.4: "hard 15-minute cap per call". */
export const MAX_CALL_DURATION_MS = 15 * 60_000

/**
 * Legal transitions. Anything else is a bug in the session runtime, and it should fail
 * loudly in a test rather than quietly writing a state nobody can explain later.
 */
const TRANSITIONS: Readonly<Record<CallState, readonly CallState[]>> = {
  ringing: ['connecting', 'failing', 'ended', 'voicemail'],
  connecting: ['greeting', 'failing', 'ended', 'voicemail', 'transferring'],
  greeting: ['active', 'failing', 'transferring', 'voicemail', 'ended'],
  active: ['tool_pending', 'failing', 'transferring', 'voicemail', 'ended'],
  tool_pending: ['active', 'failing', 'transferring', 'voicemail', 'ended'],
  // The failure ladder's holding state. It can recover (levels 0-3 often do), hand over
  // to a person (level 4), take a message (level 5), or give up (level 6).
  failing: ['active', 'transferring', 'voicemail', 'ended'],
  transferring: ['transferred', 'voicemail', 'ended'],
  transferred: [],
  voicemail: ['ended'],
  ended: [],
}

export function isTerminal(state: CallState): boolean {
  return TERMINAL_CALL_STATES.includes(state)
}

export function canTransition(from: CallState, to: CallState): boolean {
  return (TRANSITIONS[from] ?? []).includes(to)
}

export type CallDeps = {
  readonly calls: CallRepository
  readonly holds: HoldRepository
  readonly audit: AuditRepository
  readonly clock: Clock
}

/* ------------------------------------------------------------------- start */

export interface StartCallInput {
  readonly providerCallSid: string
  readonly fromNumber: string
  readonly toNumber: string
}

/**
 * Records an inbound call, or returns the existing row for a redelivered webhook.
 *
 * Telephony providers retry webhooks. `(provider, provider_call_sid)` is unique in the
 * schema for exactly this reason, and returning the existing row rather than throwing
 * means a retry is a no-op instead of a 500 that makes the provider retry harder.
 */
export async function startCall(
  deps: Pick<CallDeps, 'calls' | 'clock'>,
  businessId: string,
  input: StartCallInput,
): Promise<Result<{ call: CallRow; created: boolean }>> {
  return attempt(async () => {
    const existing = await deps.calls.findByProviderSid(businessId, input.providerCallSid)
    if (existing !== null) return { call: existing, created: false }

    const now = deps.clock.now()
    const call = await deps.calls.insert(businessId, {
      providerCallSid: input.providerCallSid,
      fromNumber: assertE164('fromNumber', input.fromNumber),
      toNumber: assertE164('toNumber', input.toNumber),
      startedAt: now,
    })
    return { call, created: true }
  })
}

/* -------------------------------------------------------------- transition */

export async function transitionCall(
  deps: Pick<CallDeps, 'calls' | 'clock'>,
  businessId: string,
  callId: string,
  to: CallState,
): Promise<Result<CallRow>> {
  return attempt(async () => {
    const call = await deps.calls.findById(businessId, callId)
    if (call === null) throw new NotFoundError('call', callId)

    if (call.state === to) return call
    if (!canTransition(call.state, to)) {
      throw new InvalidInputError('state', `cannot move a call from ${call.state} to ${to}`)
    }

    const now = deps.clock.now()
    const patch: Parameters<CallRepository['update']>[2] = { state: to, lastActivityAt: now }
    if (to === 'greeting' && call.answeredAt === null) patch.answeredAt = now
    if (to === 'transferred') patch.transferred = true

    return deps.calls.update(businessId, callId, patch)
  })
}

/**
 * Stamps `last_activity_at`. Called on every turn and every tool result.
 *
 * Cheap on purpose — a single column write, no read first. It runs several times a
 * second on an active call, and the watchdog's correctness depends on it never being
 * skipped because it looked expensive.
 */
export async function touchCall(
  deps: Pick<CallDeps, 'calls' | 'clock'>,
  businessId: string,
  callId: string,
): Promise<void> {
  await deps.calls.update(businessId, callId, { lastActivityAt: deps.clock.now() })
}

/* --------------------------------------------------------------------- end */

export interface EndCallInput {
  readonly callId: string
  readonly reason: string
  readonly state?: Extract<CallState, 'ended' | 'transferred' | 'voicemail'>
  readonly summary?: string | null
  readonly primaryIntent?: string | null
  readonly resolvedByAi?: boolean
  readonly costMinor?: number
  readonly tokensIn?: number
  readonly tokensOut?: number
}

/**
 * Closes a call and releases its holds.
 *
 * The hold release is MASTER-PLAN 4.3 mitigation 1 and it happens here rather than in a
 * job, because the whole value of it is that it is immediate: a caller who hangs up
 * halfway through choosing a time must not keep three slots dark for the rest of the
 * TTL. Releasing is best-effort — a failure there must not stop the call from being
 * recorded as ended, or the watchdog inherits a row it will have to clean up anyway.
 */
export async function endCall(
  deps: CallDeps,
  businessId: string,
  input: EndCallInput,
): Promise<Result<CallRow>> {
  return attempt(async () => {
    const call = await deps.calls.findById(businessId, input.callId)
    if (call === null) throw new NotFoundError('call', input.callId)
    if (isTerminal(call.state)) return call

    const now = deps.clock.now()
    const durationSec = Math.max(0, Math.round((now.getTime() - call.startedAt.getTime()) / 1000))

    const patch: Parameters<CallRepository['update']>[2] = {
      state: input.state ?? 'ended',
      endedAt: now,
      lastActivityAt: now,
      durationSec,
      endReason: input.reason,
    }
    if (input.summary !== undefined) patch.summary = input.summary
    if (input.primaryIntent !== undefined) patch.primaryIntent = input.primaryIntent
    if (input.resolvedByAi !== undefined) patch.resolvedByAi = input.resolvedByAi
    if (input.costMinor !== undefined) patch.costMinor = input.costMinor
    if (input.tokensIn !== undefined) patch.tokensIn = input.tokensIn
    if (input.tokensOut !== undefined) patch.tokensOut = input.tokensOut
    if ((input.state ?? 'ended') === 'transferred') patch.transferred = true

    const ended = await deps.calls.update(businessId, input.callId, patch)

    await releaseHoldsForCall(deps, businessId, input.callId)

    return ended
  })
}

/** True when the hard 15-minute cap in MASTER-PLAN 6.4 has been reached. */
export function hasExceededDurationCap(call: CallRow, now: Date): boolean {
  return now.getTime() - call.startedAt.getTime() >= MAX_CALL_DURATION_MS
}

/* ---------------------------------------------------------------- watchdog */

export interface WatchdogResult {
  readonly closed: readonly string[]
  readonly examined: number
}

/**
 * The watchdog from MASTER-PLAN 3.3, run every 30 seconds.
 *
 * `businessId` is `null` for the platform-wide job, for the same reason
 * `HoldRepository.deleteExpired` allows it: a janitor is not acting for a tenant, and
 * making it enumerate every business first would be slower and no safer.
 *
 * Each call is closed in its own attempt. One row that fails to close — a call deleted
 * out from under the job, a lock held by the session that is still winding down — must
 * not abandon the rest of the batch, because the rest of the batch is the part that is
 * actually stuck.
 */
export async function closeStaleCalls(
  deps: CallDeps,
  businessId: string | null,
  options: { readonly idleMs?: number; readonly limit?: number } = {},
): Promise<WatchdogResult> {
  const idleMs = options.idleMs ?? CALL_WATCHDOG_IDLE_MS
  const now = deps.clock.now()
  const stale = await deps.calls.findStale(
    businessId,
    new Date(now.getTime() - idleMs),
    options.limit ?? 100,
  )

  const closed: string[] = []
  for (const call of stale) {
    const result = await endCall(deps, call.businessId, {
      callId: call.id,
      reason: 'watchdog_timeout',
      state: 'ended',
      resolvedByAi: false,
    })
    if (result.ok) closed.push(call.id)
  }

  return { closed, examined: stale.length }
}
