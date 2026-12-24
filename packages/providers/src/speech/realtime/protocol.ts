/**
 * The subset of the OpenAI Realtime wire protocol this engine speaks, Zod-validated on
 * the way in (CLAUDE.md #7).
 *
 * Only the events that are acted on are modelled. Everything else parses as `unknown` and
 * is ignored by name — a permissive tail is correct here because the API adds events and
 * a strict union would turn a new server event into a dropped call.
 *
 * The client events are typed as builders rather than as a schema: they are constructed,
 * not parsed, and a builder is where the invariants belong (audio is always base64 pcm16,
 * a truncate always carries an `audio_end_ms`).
 */

import { z } from 'zod'
import type { LLMToolDefinition } from '../../llm/types'

export const REALTIME_URL = 'wss://api.openai.com/v1/realtime'
/** The Realtime API is pcm16 mono at 24 kHz in both directions. */
export const REALTIME_SAMPLE_RATE = 24000 as const

/* --------------------------------------------------------------- inbound */

const usageSchema = z
  .object({
    input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
    input_token_details: z
      .object({
        cached_tokens: z.number().optional(),
        audio_tokens: z.number().optional(),
        text_tokens: z.number().optional(),
      })
      .optional(),
    output_token_details: z
      .object({ audio_tokens: z.number().optional(), text_tokens: z.number().optional() })
      .optional(),
  })
  .optional()

export const serverEventSchema = z.object({
  type: z.string(),
  event_id: z.string().optional(),
  item_id: z.string().optional(),
  response_id: z.string().optional(),
  call_id: z.string().optional(),
  name: z.string().optional(),
  arguments: z.string().optional(),
  delta: z.string().optional(),
  transcript: z.string().optional(),
  audio_end_ms: z.number().optional(),
  error: z
    .object({
      type: z.string().optional(),
      code: z.string().nullish(),
      message: z.string().optional(),
    })
    .optional(),
  response: z
    .object({
      id: z.string().optional(),
      status: z.string().optional(),
      status_details: z.unknown().optional(),
      usage: usageSchema,
      output: z
        .array(
          z.object({
            id: z.string().optional(),
            type: z.string().optional(),
            name: z.string().optional(),
            call_id: z.string().optional(),
            arguments: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  item: z
    .object({
      id: z.string().optional(),
      type: z.string().optional(),
      role: z.string().optional(),
      name: z.string().optional(),
      call_id: z.string().optional(),
      arguments: z.string().optional(),
    })
    .optional(),
})

export type ServerEvent = z.infer<typeof serverEventSchema>

export function parseServerEvent(raw: string): ServerEvent | null {
  try {
    const parsed = serverEventSchema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/* --------------------------------------------------------------- outbound */

export interface TurnDetectionConfig {
  /** Server-side VAD. The reason this engine is the v1 default (ADR-004). */
  readonly type: 'server_vad'
  readonly threshold: number
  readonly prefix_padding_ms: number
  /** The endpointer's budget — the single largest lever on turn latency (VOICE.md §6). */
  readonly silence_duration_ms: number
  readonly create_response: boolean
}

export const DEFAULT_TURN_DETECTION: TurnDetectionConfig = {
  type: 'server_vad',
  threshold: 0.5,
  prefix_padding_ms: 300,
  silence_duration_ms: 320,
  create_response: true,
}

export interface SessionConfigInput {
  readonly instructions: string
  readonly voice: string
  readonly tools: readonly LLMToolDefinition[]
  readonly temperature?: number
  readonly turnDetection?: TurnDetectionConfig
  readonly transcriptionModel?: string
}

/**
 * The one `session.update` a call sends.
 *
 * Sent once and never again. `instructions` and `tools` are the cacheable static prefix,
 * and re-sending a changed prefix mid-call throws the cache away — which on a nine-minute
 * conversation is the difference between $0.11 and $0.46 a minute (MASTER-PLAN 6.3).
 */
export function sessionUpdate(config: SessionConfigInput): string {
  return JSON.stringify({
    type: 'session.update',
    session: {
      modalities: ['audio', 'text'],
      instructions: config.instructions,
      voice: config.voice,
      input_audio_format: 'pcm16',
      output_audio_format: 'pcm16',
      input_audio_transcription: { model: config.transcriptionModel ?? 'whisper-1' },
      turn_detection: config.turnDetection ?? DEFAULT_TURN_DETECTION,
      tools: config.tools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
      tool_choice: 'auto',
      temperature: config.temperature ?? 0.7,
    },
  })
}

export function appendAudio(base64Pcm: string): string {
  return JSON.stringify({ type: 'input_audio_buffer.append', audio: base64Pcm })
}

export function createUserText(text: string): string {
  return JSON.stringify({
    type: 'conversation.item.create',
    item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
  })
}

export function createAssistantText(text: string): string {
  return JSON.stringify({
    type: 'conversation.item.create',
    item: { type: 'message', role: 'assistant', content: [{ type: 'text', text }] },
  })
}

export function createResponse(): string {
  return JSON.stringify({ type: 'response.create' })
}

export function cancelResponse(): string {
  return JSON.stringify({ type: 'response.cancel' })
}

/**
 * Barge-in step 3.
 *
 * `audio_end_ms` is how much of the assistant's audio the caller actually heard. The
 * server truncates both the audio and the text transcript of that item to match, so the
 * model's context and the caller's memory agree from here on.
 */
export function truncateItem(itemId: string, audioEndMs: number): string {
  return JSON.stringify({
    type: 'conversation.item.truncate',
    item_id: itemId,
    content_index: 0,
    audio_end_ms: Math.max(0, Math.floor(audioEndMs)),
  })
}

export function deleteItem(itemId: string): string {
  return JSON.stringify({ type: 'conversation.item.delete', item_id: itemId })
}

export function functionCallOutput(callId: string, output: unknown): string {
  return JSON.stringify({
    type: 'conversation.item.create',
    item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(output) },
  })
}

/**
 * An out-of-band response: spoken, but not added to the conversation.
 *
 * `conversation: 'none'` is what makes `say()` honest. A filler that entered the context
 * as an assistant turn would teach the model to imitate it (VOICE.md §6.2).
 */
export function outOfBandSpeech(text: string): string {
  return JSON.stringify({
    type: 'response.create',
    response: {
      conversation: 'none',
      modalities: ['audio', 'text'],
      instructions: `Say exactly this and nothing else: ${text}`,
    },
  })
}
