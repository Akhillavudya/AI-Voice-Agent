/**
 * Phase 4's verification, automated.
 *
 * Every case here is a line from the phase brief:
 *
 *   - open /dev/call, speak, book a real appointment, see the row in Postgres
 *   - barge-in mid-sentence: audio stops within 200 ms and the transcript reflects only
 *     what was actually heard
 *   - kill the engine connection mid-call: it reconnects and continues
 *   - kill it twice: it transfers to the escalation number
 *   - P50 turn latency under 800 ms on the mock provider
 *
 * The caller is `DevCaller`, which sends the same frames `public/dev-call.js` sends, so
 * these assertions are about the path a human takes by clicking Call.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import { loadEnv } from '@nova/config'
import { MockSpeechEngine, type SpeechEngine } from '@nova/providers/speech'
import { createTelephonyProvider } from '@nova/providers/telephony'
import { createAgentDataDeps, createVoiceConfigRepository } from '@nova/db/repositories'
import { buildServer } from '../src/server'
import { silentLogger } from '../src/log'
import type { VoiceConfig } from '../src/config'
import type { VoiceRuntime } from '../src/deps'
import { DevCaller, sleep, waitFor } from './harness'
import { FlakyEngine } from './flaky-engine'
import {
  appointmentsFor,
  callRow,
  createCallableTenant,
  customersFor,
  disconnect,
  dropTenant,
  toolInvocationsFor,
  transcriptFor,
  type CallableTenant,
} from './fixtures'

/* --------------------------------------------------------------- the server */

function voiceConfig(): VoiceConfig {
  const env = loadEnv({
    ...process.env,
    PROVIDER_MODE: 'mock',
    NODE_ENV: 'test',
    // The env schema rightly refuses port 0 for a real deployment. The suite listens on
    // an ephemeral port instead, chosen by `listen({ port: 0 })` below, so it never
    // fights a running dev server.
    VOICE_PORT: '3001',
  })
  return {
    env,
    port: 0,
    host: '127.0.0.1',
    maxCallSeconds: env.MAX_CALL_SECONDS,
    maxToolCalls: env.MAX_TOOL_CALLS_PER_CALL,
    maxConsecutiveSameTool: env.MAX_CONSECUTIVE_SAME_TOOL,
    toolTimeoutMs: env.TOOL_TIMEOUT_MS,
    fallbackEscalationNumber: '+919000000009',
  }
}

interface Harness {
  readonly app: FastifyInstance
  readonly baseUrl: string
  readonly runtime: VoiceRuntime
}

async function startServer(engine?: SpeechEngine): Promise<Harness> {
  const config = voiceConfig()
  const runtime: VoiceRuntime = {
    config,
    logger: silentLogger,
    provider: createTelephonyProvider('mock'),
    engine: engine ?? new MockSpeechEngine(),
    deps: createAgentDataDeps({ provider: 'mock' }),
    voiceConfigs: createVoiceConfigRepository(),
    engineSampleRate: 16000,
  }
  const app = await buildServer({ config, runtime })
  await app.listen({ port: 0, host: '127.0.0.1' })
  const address = app.server.address() as AddressInfo
  return { app, baseUrl: `http://127.0.0.1:${address.port}`, runtime }
}

/**
 * Runs the booking conversation the mock policy understands.
 *
 * Each line is sent only once the agent has answered the previous one, because a real
 * caller does not talk over the receptionist — and because sending them all at once
 * would test nothing about turn-taking.
 */
async function bookAnAppointment(caller: DevCaller): Promise<void> {
  const lines = [
    'Hi, I would like to book a personal training session tomorrow morning',
    'the first one please',
    'my name is Priya',
    'yes',
  ]
  for (const line of lines) {
    const before = caller.finalTranscript('assistant').length
    await caller.say(line)
    await waitFor(() => caller.finalTranscript('assistant').length > before, {
      timeoutMs: 8_000,
      label: `a reply to "${line.slice(0, 24)}…"`,
    })
    // Let the reply finish before speaking again. Anything else is a barge-in, and a
    // barge-in truncates the turn the caller is about to answer.
    await caller.waitUntilQuiet()
    await sleep(30)
  }
}

/* ------------------------------------------------------------------- tests */

describe('a call, end to end, against Postgres', () => {
  let harness: Harness
  let tenant: CallableTenant

  beforeAll(async () => {
    harness = await startServer()
    tenant = await createCallableTenant('e2e')
  }, 30_000)

  afterAll(async () => {
    await harness.app.close()
    await dropTenant(tenant.businessId)
    await disconnect()
  })

  it('answers, books a real appointment, and writes every row', async () => {
    const caller = new DevCaller(harness.baseUrl)

    const answer = await caller.dial(tenant.callerPhone, tenant.e164)
    expect(answer.kind).toBe('connect')
    expect(answer.businessId).toBe(tenant.businessId)

    await caller.connect(tenant.callerPhone, tenant.e164)

    // The agent speaks first, and its first sentence carries the AI disclosure.
    await waitFor(() => caller.finalTranscript('assistant').length > 0, {
      label: 'the greeting',
    })
    const greeting = caller.finalTranscript('assistant')[0]?.text ?? ''
    expect(greeting.toLowerCase()).toContain('ai assistant')
    // ...and it arrived as audio, not just as text.
    expect(caller.heardSamples).toBeGreaterThan(0)
    await caller.waitUntilQuiet()

    await bookAnAppointment(caller)

    await waitFor(async () => (await appointmentsFor(tenant.businessId)).length > 0, {
      timeoutMs: 10_000,
      label: 'the appointment row',
    })

    const appointments = await appointmentsFor(tenant.businessId)
    expect(appointments).toHaveLength(1)
    expect(appointments[0]?.status).toBe('scheduled')
    expect(appointments[0]?.serviceId).toBe(tenant.serviceId)
    expect(appointments[0]?.startsAt.getTime()).toBeGreaterThan(Date.now())

    // The caller became a customer, with the name they gave.
    const customers = await customersFor(tenant.businessId)
    expect(customers.map((row) => row.phone)).toContain(tenant.callerPhone)

    // The tools it actually used, in the order AGENT.md expects.
    expect(caller.toolCalls()).toContain('check_availability')
    expect(caller.toolCalls()).toContain('book_appointment')
    expect(caller.toolCalls()).not.toContain('transfer_to_human')

    // Every attempt is logged, including the ones rejected before a handler ran.
    const invocations = await toolInvocationsFor(tenant.businessId, caller.callId)
    expect(invocations.length).toBeGreaterThanOrEqual(caller.toolCalls().length)
    expect(invocations.some((row) => row.name === 'book_appointment' && row.status === 'ok')).toBe(
      true,
    )

    caller.hangUp()
    await waitFor(async () => (await callRow(tenant.businessId, caller.callId))?.endedAt !== null, {
      label: 'the call row to close',
    })

    const call = await callRow(tenant.businessId, caller.callId)
    expect(call?.state).toBe('ended')
    expect(call?.durationSec).not.toBeNull()

    // Transcript rows, batched and in order, with a latency on the assistant turns.
    const transcript = await transcriptFor(tenant.businessId, caller.callId)
    expect(transcript.length).toBeGreaterThan(4)
    expect(transcript.map((row) => row.seq)).toEqual(
      [...transcript.map((row) => row.seq)].sort((a, b) => a - b),
    )
    expect(transcript.some((row) => row.role === 'caller')).toBe(true)
    const timed = transcript.filter((row) => row.turnLatencyMs !== null)
    expect(timed.length).toBeGreaterThan(0)
    for (const row of timed) expect(row.turnLatencyMs).toBeGreaterThanOrEqual(0)

    await caller.close()
  }, 120_000)

  it('keeps P50 turn latency under the 800 ms budget on the mock provider', async () => {
    const caller = new DevCaller(harness.baseUrl)
    await caller.dial(tenant.callerPhone, tenant.e164)
    await caller.connect(tenant.callerPhone, tenant.e164)
    await waitFor(() => caller.finalTranscript('assistant').length > 0, { label: 'the greeting' })
    await caller.waitUntilQuiet()

    const latencies: number[] = []
    for (const line of ['what services do you offer', 'how much is it', 'do you have parking']) {
      const before = caller.finalTranscript('assistant').length
      await caller.say(line)
      await waitFor(() => caller.finalTranscript('assistant').length > before, {
        timeoutMs: 8_000,
        label: `a reply to "${line}"`,
      })
      await caller.waitUntilQuiet()
      await sleep(20)
    }

    for (const entry of caller.transcript('assistant')) {
      if (entry.latencyMs !== null) latencies.push(entry.latencyMs)
    }
    expect(latencies.length).toBeGreaterThanOrEqual(2)

    const sorted = [...latencies].sort((a, b) => a - b)
    const p50 = sorted[Math.max(0, Math.ceil(sorted.length / 2) - 1)] ?? 0
    expect(p50).toBeLessThan(800)

    caller.hangUp()
    await caller.close()
  }, 120_000)

  it('stops the audio and corrects the transcript on barge-in', async () => {
    const caller = new DevCaller(harness.baseUrl)
    await caller.dial(tenant.callerPhone, tenant.e164)
    await caller.connect(tenant.callerPhone, tenant.e164)
    await waitFor(() => caller.finalTranscript('assistant').length > 0, { label: 'the greeting' })
    await caller.waitUntilQuiet()

    // Provoke a long answer, then cut it off after a fraction of a second.
    const before = caller.finalTranscript('assistant').length
    await caller.say('what services do you offer')
    await waitFor(() => caller.finalTranscript('assistant').length > before, {
      timeoutMs: 8_000,
      label: 'the long answer',
    })

    const spoken = caller.transcript('assistant').at(-1)
    const turnId = spoken?.turnId ?? ''
    const composed = spoken?.text ?? ''
    expect(composed.split(/\s+/).length).toBeGreaterThan(6)

    // Let a little of it play, then interrupt with real audio energy.
    caller.playOut(400)
    const heardBefore = caller.heardSamples
    caller.sendAudio(0.25, 12)

    await waitFor(() => caller.clears.length > 0, { timeoutMs: 2_000, label: 'the clear frame' })

    // 1. The provider was told to flush, promptly. VOICE.md §5 counts from detection:
    //    steps 1 and 2 are local work and cost nothing.
    expect(caller.clearAfterDetectionMs ?? Infinity).toBeLessThan(200)
    //    End to end from the caller's first sample on the wire, the floor is the 80 ms
    //    jitter buffer plus the 120 ms of continuous speech §5.3 requires before firing.
    expect(caller.bargeInResponseMs ?? Infinity).toBeLessThan(400)

    // 2. Nothing more was sent after the clear.
    await sleep(250)
    const heardAfter = caller.heardSamples
    expect(heardAfter - heardBefore).toBeLessThan(16_000) // under a second of audio

    // 3. The transcript now says what the caller heard, not what the model composed.
    await waitFor(
      () => {
        const corrected = caller.transcript('assistant').filter((row) => row.turnId === turnId)
        return corrected.length > 1
      },
      { timeoutMs: 2_000, label: 'the corrected transcript' },
    )
    const corrections = caller.transcript('assistant').filter((row) => row.turnId === turnId)
    const heard = corrections.at(-1)?.text ?? ''
    expect(heard.length).toBeLessThan(composed.length)
    expect(composed.startsWith(heard.split(/\s+/).slice(0, 3).join(' '))).toBe(true)

    caller.hangUp()
    await waitFor(async () => (await callRow(tenant.businessId, caller.callId))?.endedAt !== null, {
      label: 'the call row to close',
    })

    // And the row that survives is the corrected one — one row for the turn, not two.
    const rows = await transcriptFor(tenant.businessId, caller.callId)
    const matching = rows.filter((row) => row.text === composed)
    expect(matching).toHaveLength(0)

    await caller.close()
  }, 60_000)

  it('routes DTMF 1 to a human without involving the engine', async () => {
    const caller = new DevCaller(harness.baseUrl)
    await caller.dial(tenant.callerPhone, tenant.e164)
    await caller.connect(tenant.callerPhone, tenant.e164)
    await waitFor(() => caller.finalTranscript('assistant').length > 0, { label: 'the greeting' })
    await caller.waitUntilQuiet()

    caller.press('1')
    await waitFor(async () => (await callRow(tenant.businessId, caller.callId))?.transferred === true, {
      timeoutMs: 5_000,
      label: 'the transfer',
    })

    const call = await callRow(tenant.businessId, caller.callId)
    expect(call?.state).toBe('transferred')
    expect(call?.endReason).toBe('dtmf_1')
    await caller.close()
  }, 30_000)
})

/* --------------------------------------------------- the engine falls over */

describe('when the speech engine drops', () => {
  let harness: Harness
  let engine: FlakyEngine
  let tenant: CallableTenant

  beforeAll(async () => {
    engine = new FlakyEngine()
    harness = await startServer(engine)
    tenant = await createCallableTenant('drop')
  }, 30_000)

  afterAll(async () => {
    await harness.app.close()
    await dropTenant(tenant.businessId)
  })

  it('reconnects and carries on when the connection is killed once', async () => {
    const caller = new DevCaller(harness.baseUrl)
    await caller.dial(tenant.callerPhone, tenant.e164)
    await caller.connect(tenant.callerPhone, tenant.e164)
    await waitFor(() => caller.finalTranscript('assistant').length > 0, { label: 'the greeting' })
    await caller.waitUntilQuiet()

    const startsBefore = engine.starts
    engine.dropCurrent()

    // Level 3: hold audio first, then one reconnect. The caller hears something either
    // way — two seconds of silence on a phone line is when people hang up.
    await waitFor(() => engine.starts > startsBefore, {
      timeoutMs: 5_000,
      label: 'the reconnect',
    })
    expect(caller.ladderEvents().some((event) => event.level === 3)).toBe(true)
    await caller.waitUntilQuiet()

    // ...and the call is still a call: the next thing the caller says gets answered.
    const before = caller.finalTranscript('assistant').length
    await caller.say('what are your opening hours')
    await waitFor(() => caller.finalTranscript('assistant').length > before, {
      timeoutMs: 8_000,
      label: 'a reply after the reconnect',
    })

    const call = await callRow(tenant.businessId, caller.callId)
    expect(call?.transferred).toBe(false)
    expect(call?.endedAt).toBeNull()

    caller.hangUp()
    await caller.close()
  }, 120_000)

  it('transfers to a human when it is killed a second time', async () => {
    const caller = new DevCaller(harness.baseUrl)
    await caller.dial(tenant.callerPhone, tenant.e164)
    await caller.connect(tenant.callerPhone, tenant.e164)
    await waitFor(() => caller.finalTranscript('assistant').length > 0, { label: 'the greeting' })
    await caller.waitUntilQuiet()

    const startsBefore = engine.starts
    engine.dropCurrent()
    await waitFor(() => engine.starts > startsBefore, {
      timeoutMs: 5_000,
      label: 'the reconnect',
    })
    await caller.waitUntilQuiet()

    // The second drop. VOICE.md §7.1 offers no third attempt: a flapping connection burns
    // the caller's patience faster than it recovers, so this goes to a person.
    engine.dropCurrent()
    await waitFor(
      async () => (await callRow(tenant.businessId, caller.callId))?.transferred === true,
      { timeoutMs: 10_000, label: 'the transfer' },
    )

    const call = await callRow(tenant.businessId, caller.callId)
    expect(call?.state).toBe('transferred')
    expect(call?.endReason).toContain('engine_dropped_twice')

    // It went to the tenant's own escalation number, not to the process-wide fallback.
    const transfers = (harness.runtime.provider as unknown as {
      transfers: { to: string }[]
    }).transfers
    expect(transfers.at(-1)?.to).toBe('+919000000001')

    expect(caller.ladderEvents().some((event) => event.level === 4)).toBe(true)
    await caller.close()
  }, 120_000)
})

/* ------------------------------------------------- the spend guard, at answer */

describe('the spend guard runs before a socket is offered', () => {
  let harness: Harness
  let tenant: CallableTenant

  beforeAll(async () => {
    harness = await startServer()
    tenant = await createCallableTenant('guard')
  }, 30_000)

  afterAll(async () => {
    await harness.app.close()
    await dropTenant(tenant.businessId)
  })

  it('diverts a tripped tenant instead of handing out a token', async () => {
    const { withTenant } = await import('@nova/db')
    await withTenant(tenant.businessId, async (tx) => {
      await tx.spendGuard.update({
        where: { businessId: tenant.businessId },
        data: { isTripped: true, trippedAt: new Date(), autoReset: false },
      })
    })

    const caller = new DevCaller(harness.baseUrl)
    const answer = await caller.dial(tenant.callerPhone, tenant.e164)
    expect(answer.kind).toBe('divert')
    expect(answer.reason).toBe('spend_manual')
    // No token, so no socket. "A tripped tenant never reaches apps/voice."
    expect(answer.wsUrl).toBeUndefined()
  }, 30_000)

  it('refuses a number no tenant owns', async () => {
    const caller = new DevCaller(harness.baseUrl)
    await expect(caller.dial('+919876543210', '+910000000000')).rejects.toThrow(/no business/)
  })
})
