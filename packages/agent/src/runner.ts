/**
 * The conversation runner: caller text in, agent text out, tools executed in between.
 *
 * It is the whole agent loop and it knows nothing about audio, HTTP, or which model is
 * behind `LLMProvider`. That is the point of Phase 3 — if the agent is not correct in
 * text, adding audio only hides the bugs. `apps/voice` will drive this same class from a
 * speech engine, and the CLI and the eval harness drive it from a terminal.
 *
 * One turn is: append what the caller said, then loop { ask the model; if it called
 * tools, execute them and feed the results back } until the model answers with speech.
 * The loop is bounded — a model that will not stop calling tools is a failure mode, and
 * the rate limiter forces a transfer rather than letting it bill by the second.
 */

import type { LLMMessage, LLMPart, LLMProvider } from '@nova/providers/llm'
import { ToolExecutor, type ExecutorOptions } from './executor'
import type { AgentDeps } from './ports'
import type { CallSession } from './session'
import { findTool } from './tools/registry'
import type { ToolResult } from './schemas/primitives'

/** Tool round trips allowed inside one caller turn before the agent must speak. */
export const MAX_TOOL_ROUNDS_PER_TURN = 6

export interface AgentTurn {
  /** What the agent says out loud. Never empty on a completed turn. */
  readonly text: string
  readonly toolCalls: readonly {
    readonly name: string
    readonly args: unknown
    readonly result: ToolResult<unknown>
  }[]
  /** True once the call is over: end_call, a completed transfer, or voicemail. */
  readonly ended: boolean
  readonly endReason: string | null
}

export interface RunnerOptions extends ExecutorOptions {
  readonly maxToolRoundsPerTurn?: number
  readonly maxTokens?: number
  readonly temperature?: number
}

export class ConversationRunner {
  private readonly messages: LLMMessage[] = []
  private readonly executor: ToolExecutor
  private turnSeq = 0
  private finished: { reason: string } | null = null

  constructor(
    deps: AgentDeps,
    private readonly llm: LLMProvider,
    private readonly session: CallSession,
    private readonly options: RunnerOptions = {},
  ) {
    this.executor = new ToolExecutor(
      deps,
      {
        businessId: session.businessId,
        callId: session.callId,
        callerPhone: session.callerPhone,
        profile: session.profile,
        config: session.config,
      },
      options,
    )
  }

  /** The transcript as the model sees it. Used by the eval harness and the CLI. */
  get transcript(): readonly LLMMessage[] {
    return this.messages
  }

  get toolCallNames(): readonly string[] {
    return this.executor.callNames
  }

  get tools(): ToolExecutor {
    return this.executor
  }

  get ended(): boolean {
    return this.finished !== null
  }

  /** The agent speaks first. The greeting carries the AI disclosure (COMPLIANCE §2). */
  async greet(): Promise<AgentTurn> {
    return this.advance()
  }

  async say(callerText: string): Promise<AgentTurn> {
    this.messages.push({ role: 'user', parts: [{ type: 'text', text: callerText }] })
    return this.advance()
  }

  private async advance(): Promise<AgentTurn> {
    const rounds = this.options.maxToolRoundsPerTurn ?? MAX_TOOL_ROUNDS_PER_TURN
    const executed: AgentTurn['toolCalls'][number][] = []

    for (let round = 0; round < rounds; round += 1) {
      this.turnSeq += 1

      const reply = await this.llm.complete({
        system: this.session.systemPrompt,
        messages: this.messages,
        tools: this.session.tools,
        ...(this.options.maxTokens === undefined ? {} : { maxTokens: this.options.maxTokens }),
        ...(this.options.temperature === undefined
          ? {}
          : { temperature: this.options.temperature }),
      })

      const assistantParts: LLMPart[] = []
      if (reply.text.length > 0) assistantParts.push({ type: 'text', text: reply.text })
      for (const toolCall of reply.toolCalls) assistantParts.push(toolCall)
      if (assistantParts.length > 0) this.messages.push({ role: 'assistant', parts: assistantParts })

      if (reply.toolCalls.length === 0) {
        return {
          text: reply.text,
          toolCalls: executed,
          ended: this.finished !== null,
          endReason: this.finished?.reason ?? null,
        }
      }

      const resultParts: LLMPart[] = []
      for (const toolCall of reply.toolCalls) {
        const result = await this.executor.execute(toolCall.name, toolCall.arguments, this.turnSeq)
        executed.push({ name: toolCall.name, args: toolCall.arguments, result })
        resultParts.push({
          type: 'tool_result',
          id: toolCall.id,
          name: toolCall.name,
          result,
        })
        this.noteEnding(toolCall.name, result)
      }
      // All results in one message, the way every tool-using model expects them: split
      // across several and models quietly stop making parallel calls.
      this.messages.push({ role: 'user', parts: resultParts })

      // Rule 2: a rate limit is not a warning. Hand the caller to a person and stop.
      if (this.executor.mustTransfer && this.finished === null) {
        const forced = await this.forceTransfer()
        executed.push(forced)
        return {
          text: reply.text,
          toolCalls: executed,
          ended: true,
          endReason: 'rate_limited',
        }
      }

      if (this.finished !== null) {
        return {
          text: reply.text,
          toolCalls: executed,
          ended: true,
          endReason: this.finished.reason,
        }
      }
    }

    // The model would not stop calling tools. Say something rather than nothing — silence
    // on a phone line is the one outcome with no recovery.
    return {
      text: 'Let me get someone from the team to help you with that.',
      toolCalls: executed,
      ended: false,
      endReason: null,
    }
  }

  private noteEnding(name: string, result: ToolResult<unknown>): void {
    const tool = findTool(name)
    if (tool === null || !tool.terminal || !result.ok) return

    if (name === 'transfer_to_human') {
      // A transfer that is not happening does not end the call: the agent still has to
      // offer voicemail. Treating it as terminal would drop the caller mid-sentence.
      const transferring = (result.data as { transferring?: unknown }).transferring
      if (transferring !== true) return
    }
    this.finished = { reason: name }
  }

  private async forceTransfer(): Promise<AgentTurn['toolCalls'][number]> {
    this.turnSeq += 1
    const args = {
      reason: 'repeated_tool_failure' as const,
      context_summary: 'The assistant hit its tool budget on this call without resolving it.',
    }
    const result = await this.executor.execute('transfer_to_human', args, this.turnSeq)
    this.finished = { reason: 'transfer_to_human' }
    return { name: 'transfer_to_human', args, result }
  }
}

/** Convenience for the CLI, the eval harness, and `apps/voice`. */
export function createRunner(
  deps: AgentDeps,
  llm: LLMProvider,
  session: CallSession,
  options: RunnerOptions = {},
): ConversationRunner {
  return new ConversationRunner(deps, llm, session, options)
}
