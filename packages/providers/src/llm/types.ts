/**
 * The `LLMProvider` interface: one turn of a tool-using conversation.
 *
 * Deliberately narrow and deliberately *data only*. It knows about text, tool calls and
 * tool results, and nothing about Nova's tools, prompt, or call state — otherwise
 * `packages/agent` and `packages/providers` would import each other and neither could be
 * tested alone. A tool is a name, a description, and a JSON Schema; that is the common
 * denominator of every model API worth supporting.
 *
 * No streaming here. Phase 3 runs in text and needs whole turns; the realtime speech
 * engines in MASTER-PLAN 6.3 own their own socket and do not go through this interface.
 */

/** JSON Schema for one tool's arguments. Produced from the Zod schema in @nova/agent. */
export type JsonSchema = Readonly<Record<string, unknown>>

export interface LLMToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchema
}

export interface LLMTextPart {
  readonly type: 'text'
  readonly text: string
}

export interface LLMToolCallPart {
  readonly type: 'tool_call'
  readonly id: string
  readonly name: string
  /** Raw, exactly as the model emitted it. Validation is the executor's job, not ours. */
  readonly arguments: unknown
}

export interface LLMToolResultPart {
  readonly type: 'tool_result'
  readonly id: string
  readonly name: string
  /** The `ToolResult` union, already validated by the executor. */
  readonly result: unknown
}

export type LLMPart = LLMTextPart | LLMToolCallPart | LLMToolResultPart

export interface LLMMessage {
  readonly role: 'user' | 'assistant'
  readonly parts: readonly LLMPart[]
}

export interface LLMRequest {
  /** The assembled system prompt. Static prefix first, so prefix caching can work. */
  readonly system: string
  readonly messages: readonly LLMMessage[]
  readonly tools: readonly LLMToolDefinition[]
  readonly maxTokens?: number
  readonly temperature?: number
  readonly signal?: AbortSignal
}

export interface LLMUsage {
  readonly inputTokens: number
  readonly outputTokens: number
}

/**
 * One assistant turn.
 *
 * `text` and `toolCalls` are not exclusive: a model may say "let me check that" and call
 * a tool in the same turn, and on a phone line that is the desirable shape.
 */
export interface LLMReply {
  readonly text: string
  readonly toolCalls: readonly LLMToolCallPart[]
  readonly usage: LLMUsage
  readonly stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence'
}

export interface LLMProvider {
  /** Stable identifier for logs and eval reports, e.g. `'mock'`, `'anthropic'`. */
  readonly id: string
  /** The model name, for cost attribution. `'mock'` when there is no model. */
  readonly model: string
  complete(request: LLMRequest): Promise<LLMReply>
}

/* --------------------------------------------------------------- helpers */

export function textOf(message: LLMMessage): string {
  return message.parts
    .filter((part): part is LLMTextPart => part.type === 'text')
    .map((part) => part.text)
    .join(' ')
    .trim()
}

export function toolCallsOf(message: LLMMessage): readonly LLMToolCallPart[] {
  return message.parts.filter((part): part is LLMToolCallPart => part.type === 'tool_call')
}

export function toolResultsOf(message: LLMMessage): readonly LLMToolResultPart[] {
  return message.parts.filter((part): part is LLMToolResultPart => part.type === 'tool_result')
}

export function userText(text: string): LLMMessage {
  return { role: 'user', parts: [{ type: 'text', text }] }
}
