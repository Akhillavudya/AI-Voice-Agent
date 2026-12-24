/**
 * @nova/agent — tool schemas, the tool executor, the prompt builder, the conversation
 * runner, and the eval harness.
 *
 * The whole package runs in text. Phase 3 deliberately has no audio: if the agent is not
 * correct in text, adding audio only hides the bugs. `apps/voice` will drive
 * `ConversationRunner` from a speech engine without changing anything in here.
 */

export const PACKAGE_NAME = '@nova/agent' as const

/* ------------------------------------------------------------------ schemas */

export * as schemas from './schemas/tools'
export {
  CONFIRMING_TOOLS,
  TOOL_NAMES,
} from './schemas/tools'
export type { ToolName } from './schemas/tools'
export {
  codeFromCore,
  errorCode,
  fail,
  ok,
  toolResult,
} from './schemas/primitives'
export type { ErrorCode, Money, ToolError, ToolOk, ToolResult } from './schemas/primitives'
export { toJsonSchema } from './schemas/json-schema'
export type { JsonSchema } from './schemas/json-schema'

/* -------------------------------------------------------------------- tools */

export { TOOL_SPECS, findTool, toolDefinitions } from './tools/registry'
export type { ToolDefinition, ToolHandler, ToolSpec } from './tools/registry'
export type { ToolContext } from './tools/context'
export { openStateAt, resolveOpeningDays } from './tools/hours'
export type { OpeningDay, OpeningWindow, OpenState } from './tools/hours'

/* ----------------------------------------------------------------- executor */

export {
  FILLER_AFTER_MS,
  MAX_CONSECUTIVE_SAME_TOOL,
  MAX_TOOL_CALLS_PER_CALL,
  TOOL_TIMEOUT_MS,
  ToolExecutor,
  canonicalJson,
  idempotencyKey,
} from './executor'
export type { ExecutionRecord, ExecutorOptions } from './executor'

/* ------------------------------------------------------------------- prompt */

export {
  MAX_CUSTOM_INSTRUCTION_CHARS,
  PROMPT_TOKEN_BUDGET,
  buildSystemPrompt,
  estimateTokens,
  sanitiseCustomInstructions,
} from './prompt'
export type { CallerContext, PromptInput } from './prompt'

/* ------------------------------------------------------------------ session */

export { SessionSetupError, openCallSession } from './session'
export type { CallSession, CallSessionInput } from './session'

/* ------------------------------------------------------------------- runner */

export { ConversationRunner, MAX_TOOL_ROUNDS_PER_TURN, createRunner } from './runner'
export type { AgentTurn, RunnerOptions } from './runner'

/* ------------------------------------------------------------------- format */

export {
  formatMoney,
  isoWithOffset,
  money,
  spokenClock,
  spokenDateTime,
  spokenDuration,
  spokenWindow,
  weekdayNameOf,
  weekdayNameOfDate,
} from './format'

/* -------------------------------------------------------------------- ports */

export type {
  AgentDeps,
  AgentPersona,
  AiConfig,
  AiConfigRepository,
  BusinessProfile,
  BusinessProfileRepository,
  EscalationPort,
  ServiceCatalogRepository,
  ServiceCatalogRow,
  ServiceSearch,
  ToolInvocationRepository,
  ToolInvocationRow,
  ToolStatus,
  TransferOutcome,
  VoicemailOutcome,
} from './ports'
