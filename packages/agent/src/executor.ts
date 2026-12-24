/**
 * `ToolExecutor` — the eight rules in AGENT.md §4, in execution order.
 *
 * Everything the model emits passes through here, and nothing else touches a handler.
 * That is what makes the guarantees checkable in one place: no unknown tool runs, no
 * write runs unconfirmed, no tenant is ever taken from the model, no duplicate runs
 * twice, nothing runs longer than three seconds, and no malformed result reaches the
 * model. Every attempt, including the ones rejected before execution, is logged.
 *
 * It throws for exactly one class of problem: a bug in a handler that is not a
 * `ToolResult`. Even then the model receives `INTERNAL` and hears nothing about it.
 */

import { createHash } from 'node:crypto'
import { fail, type ErrorCode, type ToolResult } from './schemas/primitives'
import type { AgentDeps, ToolStatus } from './ports'
import type { ToolContext } from './tools/context'
import { findTool, type ToolSpec } from './tools/registry'

export const TOOL_TIMEOUT_MS = 3_000
export const FILLER_AFTER_MS = 800
export const MAX_TOOL_CALLS_PER_CALL = 25
export const MAX_CONSECUTIVE_SAME_TOOL = 6

export interface ExecutorOptions {
  readonly timeoutMs?: number
  readonly fillerAfterMs?: number
  readonly maxToolCalls?: number
  readonly maxConsecutiveSameTool?: number
  /**
   * Called when a tool passes `fillerAfterMs` — failure ladder level 0.
   *
   * Out of band by contract: on a real call this reaches `engine.say()` and does not
   * become a conversation turn. It exists so the caller never hears dead air while
   * Postgres is slow.
   */
  readonly onFiller?: (toolName: string) => void
  /**
   * Called when a handler returns something its own result schema rejects.
   *
   * That is always a bug, and AGENT.md §4 rule 8 says it raises an alert. The model
   * still gets a bland `INTERNAL`, but the reason must reach a developer — swallowing it
   * silently is how a field that quietly became `undefined` survives to production.
   */
  readonly onInvalidResult?: (toolName: string, issues: unknown) => void
}

export interface ExecutionRecord {
  readonly name: string
  readonly args: unknown
  readonly result: ToolResult<unknown>
  readonly status: ToolStatus
  readonly durationMs: number
  readonly turnSeq: number
  readonly idempotencyKey: string
  readonly cached: boolean
}

/** The session state a call's executor carries. One executor per call. */
export class ToolExecutor {
  private totalCalls = 0
  private lastToolName: string | null = null
  private consecutiveSameTool = 0
  private forceTransfer = false
  private readonly cache = new Map<string, ToolResult<unknown>>()
  private readonly history: ExecutionRecord[] = []

  constructor(
    private readonly deps: AgentDeps,
    private readonly session: Omit<ToolContext, 'turnSeq' | 'now'>,
    private readonly options: ExecutorOptions = {},
  ) {}

  /** True once a rate limit was hit. The runner must force a transfer (rule 2). */
  get mustTransfer(): boolean {
    return this.forceTransfer
  }

  get calls(): readonly ExecutionRecord[] {
    return this.history
  }

  /** Names in the order they were attempted. What the eval harness asserts on. */
  get callNames(): readonly string[] {
    return this.history.map((record) => record.name)
  }

  async execute(name: string, rawArgs: unknown, turnSeq: number): Promise<ToolResult<unknown>> {
    const startedAt = Date.now()

    // 1. LOOKUP. An unknown name is a model error, not a crash.
    const tool = findTool(name)
    if (tool === null) {
      return this.finish(
        { name, args: rawArgs, turnSeq, startedAt },
        fail('VALIDATION', `There is no tool called ${name}.`),
        'rejected',
      )
    }

    // 2. RATE LIMIT. A model looping on check_availability is a real failure mode and it
    //    bills by the second (MASTER-PLAN 6.4), so the limit forces a transfer rather
    //    than warning.
    const limited = this.checkRateLimits(name)
    if (limited !== null) {
      return this.finish({ name, args: rawArgs, turnSeq, startedAt }, limited, 'rejected')
    }

    // 3. VALIDATE — and 4. CONFIRM GATE.
    const parsed = tool.args.safeParse(rawArgs)
    if (!parsed.success) {
      // The confirmation flag is `z.literal(true)` in the schema, so a missing yes is
      // caught here. It is reported as CONFIRMATION_REQUIRED rather than VALIDATION
      // because the two mean different things to the agent: one says "fix your
      // arguments", the other says "go and ask the caller".
      const missingConfirmation =
        tool.requiresConfirmation && readConfirmation(rawArgs) !== true
      const result = missingConfirmation
        ? fail(
            'CONFIRMATION_REQUIRED',
            'Read the details back to the caller and get an explicit yes before doing that.',
          )
        : fail('VALIDATION', describeIssues(parsed.error.issues))
      return this.finish({ name, args: rawArgs, turnSeq, startedAt }, result, 'rejected')
    }

    const args: unknown = parsed.data

    // 5. INJECT. `businessId` comes from the calls row; it is in no schema and cannot be
    //    supplied by the model or by anything the caller says.
    const ctx: ToolContext = { ...this.session, turnSeq, now: this.deps.clock.now() }

    // 6. IDEMPOTENCY. This is what stops a model retry after a timeout double-booking.
    const key = idempotencyKey(ctx.callId, turnSeq, name, args)
    const cached = await this.lookupCached(ctx.businessId, key)
    if (cached !== null) {
      this.remember(name)
      const record: ExecutionRecord = {
        name,
        args,
        result: cached,
        status: statusOf(cached),
        durationMs: Date.now() - startedAt,
        turnSeq,
        idempotencyKey: key,
        cached: true,
      }
      this.history.push(record)
      // No second `tool_invocations` row: the key is unique in the schema, and the first
      // attempt's row is the record of what happened.
      return cached
    }

    // 7. EXECUTE, with the filler timer and the hard timeout.
    const result = await this.runWithTimeout(tool, ctx, args)

    // 8. VALIDATE OUT. Catches the class of bug where a handler returns undefined for a
    //    field and the model narrates it with confidence.
    const validated = this.validateResult(tool, result)

    this.cache.set(key, validated)
    return this.finish({ name, args, turnSeq, startedAt, key }, validated, statusOf(validated))
  }

  private checkRateLimits(name: string): ToolResult<unknown> | null {
    const maxCalls = this.options.maxToolCalls ?? MAX_TOOL_CALLS_PER_CALL
    const maxSame = this.options.maxConsecutiveSameTool ?? MAX_CONSECUTIVE_SAME_TOOL

    if (this.totalCalls >= maxCalls) {
      this.forceTransfer = true
      return fail('RATE_LIMITED', 'I am going in circles. Let me put you through to the team.')
    }
    if (name === this.lastToolName && this.consecutiveSameTool >= maxSame) {
      this.forceTransfer = true
      return fail('RATE_LIMITED', 'I am going in circles. Let me put you through to the team.')
    }
    return null
  }

  private remember(name: string): void {
    this.totalCalls += 1
    this.consecutiveSameTool = name === this.lastToolName ? this.consecutiveSameTool + 1 : 1
    this.lastToolName = name
  }

  private async lookupCached(
    businessId: string,
    key: string,
  ): Promise<ToolResult<unknown> | null> {
    const inMemory = this.cache.get(key)
    if (inMemory !== undefined) return inMemory

    const logged = await this.deps.toolLog.findByIdempotencyKey(businessId, key)
    if (logged === null) return null
    return logged.result as ToolResult<unknown>
  }

  /**
   * `Promise.race` against a timer.
   *
   * The losing handler keeps running — JavaScript cannot cancel a promise, and pretending
   * otherwise would be worse: a booking that completes after its timeout is a real
   * appointment, and the idempotency key is what stops the retry from making a second one.
   */
  private async runWithTimeout(
    tool: ToolSpec,
    ctx: ToolContext,
    args: unknown,
  ): Promise<ToolResult<unknown>> {
    const timeoutMs = this.options.timeoutMs ?? TOOL_TIMEOUT_MS
    const fillerMs = this.options.fillerAfterMs ?? FILLER_AFTER_MS

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined
    let fillerHandle: ReturnType<typeof setTimeout> | undefined

    if (this.options.onFiller !== undefined) {
      fillerHandle = setTimeout(() => this.options.onFiller?.(tool.name), fillerMs)
    }

    const timeout = new Promise<ToolResult<unknown>>((resolve) => {
      timeoutHandle = setTimeout(
        () => resolve(fail('TIMEOUT', 'That is taking longer than usual.', true)),
        timeoutMs,
      )
    })

    try {
      return await Promise.race([this.invoke(tool, ctx, args), timeout])
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle)
      if (fillerHandle !== undefined) clearTimeout(fillerHandle)
    }
  }

  private async invoke(
    tool: ToolSpec,
    ctx: ToolContext,
    args: unknown,
  ): Promise<ToolResult<unknown>> {
    try {
      return await tool.handler(this.deps, ctx, args as never)
    } catch (error: unknown) {
      // A handler that throws is a bug. The model gets a sentence it can say; the stack
      // stays here.
      this.deps.toolLog
        .record(ctx.businessId, {
          callId: ctx.callId,
          turnSeq: ctx.turnSeq,
          name: tool.name,
          args,
          result: { thrown: String(error) },
          status: 'error',
          errorCode: 'INTERNAL',
          durationMs: 0,
          idempotencyKey: `${idempotencyKey(ctx.callId, ctx.turnSeq, tool.name, args)}:threw`,
        })
        .catch(() => undefined)
      return fail('INTERNAL', 'Something went wrong at our end.', true)
    }
  }

  private validateResult(tool: ToolSpec, result: ToolResult<unknown>): ToolResult<unknown> {
    const parsed = tool.result.safeParse(result)
    if (parsed.success) return result
    this.options.onInvalidResult?.(tool.name, parsed.error.issues)
    return fail('INTERNAL', 'Something went wrong at our end.', false)
  }

  private async finish(
    attempt: {
      name: string
      args: unknown
      turnSeq: number
      startedAt: number
      key?: string
    },
    result: ToolResult<unknown>,
    status: ToolStatus,
  ): Promise<ToolResult<unknown>> {
    this.remember(attempt.name)
    const durationMs = Date.now() - attempt.startedAt
    const key =
      attempt.key ?? idempotencyKey(this.session.callId, attempt.turnSeq, attempt.name, attempt.args)

    this.history.push({
      name: attempt.name,
      args: attempt.args,
      result,
      status,
      durationMs,
      turnSeq: attempt.turnSeq,
      idempotencyKey: key,
      cached: false,
    })

    // Rule 8's other half: every attempt is written, including the ones rejected before
    // a handler ran. A rejection nobody can see is a rejection nobody can debug.
    await this.deps.toolLog.record(this.session.businessId, {
      callId: this.session.callId,
      turnSeq: attempt.turnSeq,
      name: attempt.name,
      args: attempt.args,
      result,
      status,
      errorCode: result.ok ? null : result.code,
      durationMs,
      idempotencyKey: key,
    })

    return result
  }
}

function statusOf(result: ToolResult<unknown>): ToolStatus {
  return result.ok ? 'ok' : 'error'
}

function readConfirmation(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) return undefined
  return (raw as Record<string, unknown>)['confirmed_by_caller']
}

/**
 * `sha256(callId|turnSeq|name|canonicalJson(args))`.
 *
 * `turnSeq` is in the key so the same tool called legitimately on a later turn is a
 * different call. `canonicalJson` sorts keys so `{a,b}` and `{b,a}` hash identically —
 * without it, a model that reorders its own arguments defeats the whole mechanism.
 */
export function idempotencyKey(
  callId: string,
  turnSeq: number,
  name: string,
  args: unknown,
): string {
  const payload = `${callId}|${turnSeq}|${name}|${canonicalJson(args)}`
  return createHash('sha256').update(payload).digest('hex')
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

/** Field-level, speakable, and free of internals — the model can act on this. */
function describeIssues(issues: readonly { path: (string | number)[]; message: string }[]): string {
  const first = issues[0]
  if (first === undefined) return 'Those arguments are not valid.'
  const field = first.path.join('.')
  return field.length === 0 ? first.message : `${field}: ${first.message}`
}

export type { ErrorCode }
