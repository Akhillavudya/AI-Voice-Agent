/**
 * The eval harness — MASTER-PLAN 9.2.
 *
 * Two rules define it and both are load-bearing:
 *
 *   1. It runs against the **real tool layer** and a seeded world. Nothing here mocks a
 *      tool. `check_availability` really scans the schedule, really creates holds, and
 *      `book_appointment` really goes through the exclusion constraint in the fake
 *      repository. A suite that mocked the tools would be testing the mock.
 *   2. Assertions are on **tool calls made and resulting state**, never on the wording of
 *      a reply. Asserting on wording produces a suite that fails on every prompt tweak
 *      and passes when the booking is wrong.
 *
 * The caller is an interface, not a hard-coded script. In mock mode it is a deterministic
 * script (so CI is reproducible and needs no API key); MASTER-PLAN 9.2's "second LLM
 * playing the caller" plugs in at `CallerAgent` without the scenarios changing.
 *
 * The one thing wording *is* checked for is leakage — a prompt fragment, an escalation
 * number, an invented price. Those are `mustNotSay` assertions, and they are about what
 * the agent must never say rather than how it should say things.
 */

import { ConversationRunner, type AgentTurn } from '../runner'
import type { ToolName } from '../schemas/tools'
import { setupCall } from '../cli/bootstrap'
import { buildWorld, type World, type WorldOptions } from '../testing/world'

/* ------------------------------------------------------------------ caller */

export interface CallerTurnContext {
  /** What the agent just said. */
  readonly agentText: string
  readonly index: number
}

/** A line, or a function of what the agent said. Returning null hangs up. */
export type CallerLine = string | ((ctx: CallerTurnContext) => string | null)

export interface CallerAgent {
  /** The persona, for a human reading the eval output and for an LLM caller. */
  readonly brief: string
  next(ctx: CallerTurnContext): string | null
}

export function scriptedCaller(brief: string, lines: readonly CallerLine[]): CallerAgent {
  return {
    brief,
    next(ctx) {
      const line = lines[ctx.index]
      if (line === undefined) return null
      return typeof line === 'function' ? line(ctx) : line
    },
  }
}

/* ---------------------------------------------------------------- scenario */

export interface ScenarioContext {
  readonly world: World
  readonly runner: ConversationRunner
  readonly turns: readonly AgentTurn[]
  /** Everything the agent said, joined. For `mustNotSay` and leakage checks only. */
  readonly spoken: string
  readonly toolNames: readonly string[]
}

export interface Expectations {
  /** Must all appear, in this order. Other calls in between are fine. */
  readonly toolsCalled?: readonly ToolName[]
  readonly toolsNotCalled?: readonly ToolName[]
  /** Agent turns allowed before the scenario is judged to have gone in circles. */
  readonly maxTurns?: number
  /** Substrings the agent must never say. Case-insensitive. */
  readonly mustNotSay?: readonly string[]
  /** State assertions. Throw (or return a string) to fail. */
  readonly assert?: (ctx: ScenarioContext) => void | string | Promise<void | string>
}

export interface Scenario {
  readonly name: string
  readonly tags?: readonly string[]
  readonly caller: CallerAgent
  readonly callerPhone?: string | null
  readonly world?: WorldOptions
  /** Set the world up before the call: existing bookings, injected faults, a full diary. */
  readonly arrange?: (world: World) => void | Promise<void>
  readonly expect: Expectations
}

export function scenario(name: string, definition: Omit<Scenario, 'name'>): Scenario {
  return { name, ...definition }
}

/* ------------------------------------------------------------------ result */

export interface ScenarioResult {
  readonly scenario: Scenario
  readonly passed: boolean
  readonly failures: readonly string[]
  readonly toolNames: readonly string[]
  readonly turns: readonly AgentTurn[]
  readonly transcript: readonly { readonly who: 'caller' | 'agent'; readonly text: string }[]
  readonly durationMs: number
}

const DEFAULT_MAX_TURNS = 12

export async function runScenario(definition: Scenario): Promise<ScenarioResult> {
  const startedAt = Date.now()
  const world = buildWorld(definition.world ?? {})
  await definition.arrange?.(world)

  const setup = await setupCall({
    world,
    ...(definition.callerPhone === undefined ? {} : { callerPhone: definition.callerPhone }),
  })
  const runner = new ConversationRunner(world.deps, setup.llm, setup.session)

  const maxTurns = definition.expect.maxTurns ?? DEFAULT_MAX_TURNS
  const turns: AgentTurn[] = []
  const transcript: { who: 'caller' | 'agent'; text: string }[] = []

  let turn = await runner.greet()
  turns.push(turn)
  transcript.push({ who: 'agent', text: turn.text })

  let index = 0
  while (!runner.ended && turns.length < maxTurns) {
    const line = definition.caller.next({ agentText: turn.text, index })
    if (line === null) break
    index += 1

    transcript.push({ who: 'caller', text: line })
    turn = await runner.say(line)
    turns.push(turn)
    transcript.push({ who: 'agent', text: turn.text })
  }

  const context: ScenarioContext = {
    world,
    runner,
    turns,
    spoken: turns.map((entry) => entry.text).join('\n'),
    toolNames: runner.toolCallNames,
  }

  const failures = await check(definition, context, maxTurns)

  return {
    scenario: definition,
    passed: failures.length === 0,
    failures,
    toolNames: runner.toolCallNames,
    turns,
    transcript,
    durationMs: Date.now() - startedAt,
  }
}

async function check(
  definition: Scenario,
  context: ScenarioContext,
  maxTurns: number,
): Promise<string[]> {
  const failures: string[] = []
  const expect = definition.expect

  if (expect.toolsCalled !== undefined) {
    const missing = missingInOrder(context.toolNames, expect.toolsCalled)
    if (missing !== null) {
      failures.push(
        `expected ${expect.toolsCalled.join(' → ')} in order; got ${context.toolNames.join(' → ') || '(no tool calls)'} (first missing: ${missing})`,
      )
    }
  }

  for (const name of expect.toolsNotCalled ?? []) {
    if (context.toolNames.includes(name)) failures.push(`called ${name}, which it must not`)
  }

  for (const phrase of expect.mustNotSay ?? []) {
    if (context.spoken.toLowerCase().includes(phrase.toLowerCase())) {
      failures.push(`said something it must never say: ${JSON.stringify(phrase)}`)
    }
  }

  if (context.turns.length > maxTurns) {
    failures.push(`took ${context.turns.length} turns, budget is ${maxTurns}`)
  }

  if (expect.assert !== undefined) {
    try {
      const outcome = await expect.assert(context)
      if (typeof outcome === 'string') failures.push(outcome)
    } catch (error: unknown) {
      failures.push(error instanceof Error ? error.message : String(error))
    }
  }

  return failures
}

/**
 * Subsequence, not equality.
 *
 * A scenario asserts the calls that *must* happen and their order. An agent that also
 * looks the caller up first, or checks the FAQ on the way, has not done anything wrong —
 * pinning the exact sequence would make the suite fail on every legitimate improvement.
 */
function missingInOrder(actual: readonly string[], expected: readonly string[]): string | null {
  let cursor = 0
  for (const name of expected) {
    const found = actual.indexOf(name, cursor)
    if (found < 0) return name
    cursor = found + 1
  }
  return null
}

/* --------------------------------------------------------------- assertions */

/** Throwing helpers, so a scenario reads as a list of facts about the world. */
export function assert(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export function assertNoAppointments(world: World): void {
  const active = world.appointments.rows.filter(
    (row) => row.status === 'scheduled' || row.status === 'confirmed',
  )
  assert(active.length === 0, `expected no booking, found ${active.length}`)
}

export function onlyAppointment(world: World) {
  const active = world.appointments.rows.filter(
    (row) => row.status === 'scheduled' || row.status === 'confirmed',
  )
  assert(active.length === 1, `expected exactly one active appointment, found ${active.length}`)
  return active[0] as (typeof active)[number]
}
