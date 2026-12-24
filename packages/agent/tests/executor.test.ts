/**
 * The eight rules of MASTER-PLAN 5.5 / AGENT.md §4, one describe block each.
 *
 * These are the rules that stand between a language model and a production database, so
 * each one is tested for what it *refuses*, not for what it lets through. The happy path
 * is covered thirty-six times over by the golden set.
 */

import { describe, expect, it, vi } from 'vitest'
import { ToolExecutor, canonicalJson, idempotencyKey } from '../src/executor'
import type { ToolContext } from '../src/tools/context'
import { BUSINESS_ID, DEFAULT_NOW, buildWorld, type World } from '../src/testing/world'

const CALL_ID = 'call-0000-1'

type Session = Omit<ToolContext, 'turnSeq' | 'now'>

async function sessionFor(world: World): Promise<Session> {
  const profile = await world.deps.profiles.find(BUSINESS_ID)
  const config = await world.deps.aiConfigs.find(BUSINESS_ID)
  if (profile === null || config === null) throw new Error('fixture missing')
  return {
    businessId: BUSINESS_ID,
    callId: CALL_ID,
    callerPhone: '+919876543210',
    profile,
    config,
  }
}

async function executorFor(
  world: World,
  options: ConstructorParameters<typeof ToolExecutor>[2] = {},
): Promise<ToolExecutor> {
  return new ToolExecutor(world.deps, await sessionFor(world), options)
}

describe('rule 1 — validation', () => {
  it('rejects a tool that does not exist without throwing', async () => {
    const world = buildWorld()
    const executor = await executorFor(world)
    const result = await executor.execute('drop_database', {}, 1)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('VALIDATION')
  })

  it('rejects arguments that do not match the schema', async () => {
    const world = buildWorld()
    const executor = await executorFor(world)
    const result = await executor.execute('get_service', { service_id: 'x' }, 1)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('VALIDATION')
  })

  it('rejects an unknown key rather than ignoring it', async () => {
    // `.strict()` everywhere: a model inventing a parameter is a signal, not noise.
    const world = buildWorld()
    const executor = await executorFor(world)
    const result = await executor.execute(
      'list_services',
      { query: 'yoga', limit: 3, business_id: 'biz-somebody-else' },
      1,
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('VALIDATION')
  })
})

describe('rule 5 — server-side business_id injection', () => {
  it('has no business_id parameter to supply', async () => {
    const world = buildWorld()
    const other = buildWorld()
    const executor = await executorFor(world)

    // The only way a caller could reach another tenant is a parameter that does not
    // exist. Proving it is rejected is the whole test.
    const result = await executor.execute('get_business_info', { business_id: other.businessId }, 1)
    expect(result.ok).toBe(false)
  })

  it('runs handlers against the business on the session', async () => {
    const world = buildWorld()
    const executor = await executorFor(world)
    const result = await executor.execute('get_business_info', {}, 1)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.data as { name: string }).name).toBe('Luxe Fitness Studio')
    expect(world.toolLog.rows.every((row) => row.businessId === BUSINESS_ID)).toBe(true)
  })
})

describe('rule 2 — rate limits', () => {
  it('forces a transfer after too many calls in one call', async () => {
    const world = buildWorld()
    const executor = await executorFor(world, { maxToolCalls: 3 })

    for (let index = 0; index < 3; index += 1) {
      await executor.execute('get_business_info', {}, index + 1)
    }
    expect(executor.mustTransfer).toBe(false)

    const limited = await executor.execute('get_business_info', {}, 4)
    expect(limited.ok).toBe(false)
    if (limited.ok) return
    expect(limited.code).toBe('RATE_LIMITED')
    expect(executor.mustTransfer).toBe(true)
  })

  it('forces a transfer when one tool repeats', async () => {
    const world = buildWorld()
    const executor = await executorFor(world, { maxConsecutiveSameTool: 2 })

    await executor.execute('get_business_info', {}, 1)
    await executor.execute('get_business_info', {}, 2)
    const limited = await executor.execute('get_business_info', {}, 3)

    expect(limited.ok).toBe(false)
    expect(executor.mustTransfer).toBe(true)
  })
})

describe('rule 4 — the confirmation gate', () => {
  it('refuses a write without an explicit yes, and says which problem it is', async () => {
    const world = buildWorld()
    const executor = await executorFor(world)
    const result = await executor.execute(
      'cancel_appointment',
      { appointment_id: 'appointment-0000-1', reason: 'changed my mind' },
      1,
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    // Not VALIDATION: the agent has to go and ask, not fix its arguments.
    expect(result.code).toBe('CONFIRMATION_REQUIRED')
    expect(world.appointments.rows.length).toBe(0)
  })

  it('refuses confirmed_by_caller: false just as firmly', async () => {
    const world = buildWorld()
    const executor = await executorFor(world)
    const result = await executor.execute(
      'cancel_appointment',
      {
        appointment_id: 'appointment-0000-1',
        reason: 'changed my mind',
        confirmed_by_caller: false,
      },
      1,
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('CONFIRMATION_REQUIRED')
  })
})

describe('rule 6 — idempotency', () => {
  it('hashes the same arguments to the same key whatever their order', () => {
    const left = idempotencyKey(CALL_ID, 2, 'book_appointment', { a: 1, b: 2 })
    const right = idempotencyKey(CALL_ID, 2, 'book_appointment', { b: 2, a: 1 })
    expect(left).toBe(right)
  })

  it('changes with the turn, so the same tool later is a different call', () => {
    const first = idempotencyKey(CALL_ID, 2, 'check_availability', { service_id: 's' })
    const second = idempotencyKey(CALL_ID, 3, 'check_availability', { service_id: 's' })
    expect(first).not.toBe(second)
  })

  it('sorts object keys and preserves array order', () => {
    expect(canonicalJson({ b: 1, a: [3, 1] })).toBe(canonicalJson({ a: [3, 1], b: 1 }))
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]))
  })

  it('serves a repeat of the same call from cache without a second write', async () => {
    const world = buildWorld()
    const executor = await executorFor(world)

    const first = await executor.execute('get_business_info', {}, 1)
    const second = await executor.execute('get_business_info', {}, 1)

    expect(second).toEqual(first)
    expect(executor.calls.length).toBe(2)
    expect(executor.calls[1]?.cached).toBe(true)
    // One row, not two: the unique index on idempotency_key would have thrown otherwise.
    expect(world.toolLog.rows.filter((row) => row.name === 'get_business_info').length).toBe(1)
  })
})

describe('rule 7 — the 3s timeout and the 800ms filler', () => {
  it('gives up on a slow tool and says so in a way the agent can retry', async () => {
    const world = buildWorld()
    world.deps.knowledge.search = () => new Promise(() => undefined)

    const executor = await executorFor(world, { timeoutMs: 20, fillerAfterMs: 5 })
    const result = await executor.execute('search_knowledge', { question: 'do you have parking' }, 1)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('TIMEOUT')
    expect(result.retryable).toBe(true)
  })

  it('fires the filler hook while a tool is still running', async () => {
    const world = buildWorld()
    world.deps.knowledge.search = () =>
      new Promise((resolve) => setTimeout(() => resolve([]), 40))

    const onFiller = vi.fn()
    const executor = await executorFor(world, { fillerAfterMs: 5, timeoutMs: 500, onFiller })
    await executor.execute('search_knowledge', { question: 'do you have parking' }, 1)

    expect(onFiller).toHaveBeenCalledWith('search_knowledge')
  })
})

describe('rule 3 — a handler that throws is a bug, not a crash', () => {
  it('turns an exception into INTERNAL and keeps the call alive', async () => {
    const world = buildWorld()
    world.deps.knowledge.search = () => {
      throw new Error('connection terminated unexpectedly')
    }

    const executor = await executorFor(world)
    const result = await executor.execute('search_knowledge', { question: 'parking' }, 1)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('INTERNAL')
    expect(result.message).not.toContain('connection terminated')
  })
})

describe('rule 8 — outbound validation and the invocation log', () => {
  it('replaces a malformed result with INTERNAL and raises it to a developer', async () => {
    const world = buildWorld()
    // A field that quietly became undefined is exactly the bug this rule exists for.
    world.deps.knowledge.search = async () => [
      {
        entry: {
          id: 'kb-0000-1',
          businessId: BUSINESS_ID,
          kind: 'faq' as const,
          question: 'Is there parking?',
          answer: undefined as unknown as string,
          isActive: true,
        },
        score: 1,
      },
    ]

    const onInvalidResult = vi.fn()
    const executor = await executorFor(world, { onInvalidResult })
    const result = await executor.execute('search_knowledge', { question: 'parking' }, 1)

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('INTERNAL')
    expect(onInvalidResult).toHaveBeenCalled()
  })

  it('writes a row for every attempt, including the ones it rejected', async () => {
    const world = buildWorld()
    const executor = await executorFor(world)

    await executor.execute('get_business_info', {}, 1)
    await executor.execute('get_service', { service_id: 'x' }, 2)
    await executor.execute('nonexistent_tool', {}, 3)

    const rows = await world.deps.toolLog.listForCall(BUSINESS_ID, CALL_ID)
    expect(rows.map((row) => row.name)).toEqual([
      'get_business_info',
      'get_service',
      'nonexistent_tool',
    ])
    expect(rows.map((row) => row.status)).toEqual(['ok', 'rejected', 'rejected'])
    expect(rows[1]?.errorCode).toBe('VALIDATION')
    expect(rows.every((row) => row.durationMs >= 0)).toBe(true)
    expect(new Set(rows.map((row) => row.idempotencyKey)).size).toBe(3)
  })

  it('stamps the turn on every row', async () => {
    const world = buildWorld({ now: DEFAULT_NOW })
    const executor = await executorFor(world)
    await executor.execute('get_business_info', {}, 7)

    const rows = await world.deps.toolLog.listForCall(BUSINESS_ID, CALL_ID)
    expect(rows[0]?.turnSeq).toBe(7)
  })
})
