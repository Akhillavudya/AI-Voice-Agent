/**
 * llm provider — interface, implementations, and a mock that actually works.
 *
 * `PROVIDER_MODE=mock` must give a fully functional product with zero API keys
 * (CLAUDE.md #5). The mock is not a stub; it is a first-class implementation — a
 * deterministic receptionist policy that books, refuses to guess, and walks the failure
 * ladder, which is what lets `pnpm agent:eval` run the golden set in CI with no network.
 *
 * There is deliberately no hosted implementation here yet. MASTER-PLAN 6.3 chooses the
 * speech/LLM engine in the voice phase, and picking one here would pre-empt it. The
 * interface is the whole point: `packages/agent` never learns which one it is talking to.
 */

export const CONCERN = 'llm' as const

export type {
  JsonSchema,
  LLMMessage,
  LLMPart,
  LLMProvider,
  LLMReply,
  LLMRequest,
  LLMTextPart,
  LLMToolCallPart,
  LLMToolDefinition,
  LLMToolResultPart,
  LLMUsage,
} from './types'

export { textOf, toolCallsOf, toolResultsOf, userText } from './types'

export { mockLLM } from './mock/brain'
export type { MockLLMOptions } from './mock/brain'
