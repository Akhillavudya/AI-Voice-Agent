/**
 * Argument parsing and wiring shared by `agent:chat` and `agent:eval`.
 *
 * Both CLIs run against the in-memory world (`@nova/agent/testing`) and the mock LLM. No
 * database, no API key, no network — `pnpm agent:chat` works on a fresh clone, which is
 * CLAUDE.md rule 5 applied to the development loop rather than just to the app.
 */

import { mockLLM, type LLMProvider } from '@nova/providers/llm'
import { openCallSession, type CallSession } from '../session'
import { buildWorld, BUSINESS_SLUG, DEFAULT_NOW, type World, type WorldOptions } from '../testing/world'

export interface CliArgs {
  readonly flags: ReadonlyMap<string, string>
  readonly positional: readonly string[]
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const flags = new Map<string, string>()
  const positional: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] as string
    if (!token.startsWith('--')) {
      positional.push(token)
      continue
    }
    const [name, inline] = splitFlag(token.slice(2))
    if (inline !== null) {
      flags.set(name, inline)
      continue
    }
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      flags.set(name, 'true')
    } else {
      flags.set(name, next)
      index += 1
    }
  }

  return { flags, positional }
}

function splitFlag(raw: string): [string, string | null] {
  const equals = raw.indexOf('=')
  return equals < 0 ? [raw, null] : [raw.slice(0, equals), raw.slice(equals + 1)]
}

export interface CallSetup {
  readonly world: World
  readonly session: CallSession
  readonly llm: LLMProvider
  readonly callId: string
}

export interface CallSetupOptions extends WorldOptions {
  readonly slug?: string
  readonly callerPhone?: string | null
  readonly world?: World
}

const CALLER_DEFAULT = '+919876543210'

/**
 * A world, a call row, and a session ready for the runner.
 *
 * The call row is inserted for real rather than faked: `tool_invocations` and the holds
 * table are both keyed on `call_id`, and a harness that skipped it would exercise a code
 * path nothing in production takes.
 */
export async function setupCall(options: CallSetupOptions = {}): Promise<CallSetup> {
  const world = options.world ?? buildWorld(options)
  const profile = await world.deps.profiles.findBySlug(options.slug ?? BUSINESS_SLUG)
  if (profile === null) throw new Error(`no business with slug ${options.slug ?? BUSINESS_SLUG}`)

  const callerPhone = options.callerPhone === undefined ? CALLER_DEFAULT : options.callerPhone
  const now = world.deps.clock.now()

  const call = await world.deps.calls.insert(profile.businessId, {
    providerCallSid: `mock-${now.getTime()}`,
    fromNumber: callerPhone ?? '+910000000000',
    toNumber: profile.publicPhone ?? '+910000000000',
    startedAt: now,
  })

  // Caller ID is resolved before the prompt is built so a returning customer is greeted
  // by name rather than being asked who they are (MASTER-PLAN 5.6, [CONTEXT]).
  const known =
    callerPhone === null ? null : await world.deps.customers.findByPhone(profile.businessId, callerPhone)

  const session = await openCallSession(world.deps, {
    businessId: profile.businessId,
    callId: call.id,
    callerPhone,
    now,
    knownCustomerName: known?.name ?? null,
  })

  return { world, session, llm: mockLLM(), callId: call.id }
}

export { DEFAULT_NOW }
