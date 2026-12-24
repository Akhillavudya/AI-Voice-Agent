/**
 * Exotel AgentStream — the default provider, because Twilio cannot supply a domestic
 * Indian inbound number (ADR-003).
 *
 * The whole wire format is VOICE.md §2:
 *
 *     encoding    linear PCM, signed 16-bit, little-endian ("slin")
 *     rate        8000 Hz mono, 16,000 bytes/sec
 *     320 bytes   = 160 samples = 20 ms   <- the required multiple
 *     1,600 bytes = 800 samples = 100 ms  <- the outbound chunk
 *     payload     base64 inside a JSON text frame, under 100 KB
 *
 * The one detail that costs an afternoon if missed: `stream_sid` must be echoed on
 * *every* outbound frame. A frame without it is silently dropped, which presents as "the
 * agent is mute" with no error anywhere.
 */

import { z } from 'zod'
import { bytesFromPcm16, decodeBase64, encodeBase64, pcm16FromBytes } from '../audio/pcm'
import type {
  AudioSpec,
  E164,
  IncomingCallContext,
  InboundEvent,
  MediaSessionRef,
  RawRequest,
  TelephonyProvider,
  AnswerInstruction,
} from './types'

export const EXOTEL_AUDIO_SPEC: AudioSpec = {
  sampleRate: 8000,
  encoding: 'pcm16',
  frameMs: 20,
  frameBytes: 320,
  outboundChunkMs: 100,
  maxPayloadBytes: 100_000,
}

/* ------------------------------------------------------------ inbound frames */

const mediaFormatSchema = z.object({
  encoding: z.string(),
  sample_rate: z.union([z.number(), z.string()]).optional(),
  bit_rate: z.string().optional(),
})

const startSchema = z.object({
  event: z.literal('start'),
  sequence_number: z.union([z.number(), z.string()]).optional(),
  stream_sid: z.string().min(1),
  start: z.object({
    stream_sid: z.string().min(1).optional(),
    call_sid: z.string().min(1),
    account_sid: z.string().optional(),
    from: z.string().min(1),
    to: z.string().min(1),
    custom_parameters: z.record(z.string()).optional(),
    media_format: mediaFormatSchema.optional(),
  }),
})

const mediaSchema = z.object({
  event: z.literal('media'),
  sequence_number: z.union([z.number(), z.string()]).optional(),
  stream_sid: z.string().min(1).optional(),
  media: z.object({
    chunk: z.union([z.number(), z.string()]).optional(),
    timestamp: z.union([z.number(), z.string()]).optional(),
    payload: z.string(),
  }),
})

const inboundSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('connected'), protocol: z.string().optional(), version: z.string().optional() }),
  startSchema,
  mediaSchema,
  z.object({
    event: z.literal('dtmf'),
    stream_sid: z.string().optional(),
    dtmf: z.object({ digit: z.string().min(1) }),
  }),
  z.object({
    event: z.literal('mark'),
    stream_sid: z.string().optional(),
    mark: z.object({ name: z.string() }),
  }),
  z.object({
    event: z.literal('stop'),
    stream_sid: z.string().optional(),
    stop: z.object({ call_sid: z.string().optional(), reason: z.string().optional() }).optional(),
  }),
])

/* ------------------------------------------------------------- the webhook */

const answerWebhookSchema = z.object({
  CallSid: z.string().min(1),
  From: z.string().min(1),
  To: z.string().min(1),
  CallFrom: z.string().optional(),
  CallTo: z.string().optional(),
  Direction: z.string().optional(),
  CallType: z.string().optional(),
})

export interface ExotelOptions {
  /**
   * Shared secret checked against `?secret=` on the answer webhook.
   *
   * Exotel's App Bazaar does not sign its callbacks, so the only thing standing between
   * the answer endpoint and the open internet is a secret in the URL Exotel is
   * configured with. Undefined means the check is skipped, which is only acceptable in
   * mock mode — `packages/config` already requires the secret when the provider is live.
   */
  readonly webhookSecret?: string | undefined
  readonly sid?: string | undefined
  readonly apiKey?: string | undefined
  readonly apiToken?: string | undefined
  readonly subdomain?: string | undefined
  /** Injected so a test can assert on the outbound HTTP without a network. */
  readonly fetchImpl?: typeof fetch
}

/** E.164 normalisation for Indian numbers, which Exotel sends in three different shapes. */
export function normaliseExotelNumber(raw: string): E164 {
  const trimmed = raw.trim()
  if (trimmed.startsWith('+')) return trimmed
  const digits = trimmed.replace(/\D/g, '')
  if (digits.length === 10) return `+91${digits}`
  if (digits.startsWith('0') && digits.length === 11) return `+91${digits.slice(1)}`
  return `+${digits}`
}

export class ExotelProvider implements TelephonyProvider {
  readonly name = 'exotel' as const
  readonly audioSpec = EXOTEL_AUDIO_SPEC
  readonly echoesMarks = true

  constructor(private readonly options: ExotelOptions = {}) {}

  verifyWebhook(req: RawRequest): boolean {
    const expected = this.options.webhookSecret
    if (expected === undefined) return true
    const given = req.query['secret'] ?? req.headers['x-nova-secret']
    return typeof given === 'string' && given.length === expected.length && given === expected
  }

  parseIncomingCall(req: RawRequest): IncomingCallContext {
    const source = { ...req.query, ...req.body }
    const parsed = answerWebhookSchema.parse(source)
    return {
      from: normaliseExotelNumber(parsed.CallFrom ?? parsed.From),
      to: normaliseExotelNumber(parsed.CallTo ?? parsed.To),
      providerCallSid: parsed.CallSid,
      raw: source,
    }
  }

  /**
   * The Voicebot Applet response: a JSON body naming the socket to open.
   *
   * The token rides in the query string *and* in `custom_parameters`, and §2.3 requires
   * both to be present and to agree — one of them arrives over a path the other does
   * not, and disagreement means something in between rewrote the URL.
   */
  buildAnswerResponse(ctx: IncomingCallContext, wsUrl: string): AnswerInstruction {
    const url = new URL(wsUrl)
    const token = url.searchParams.get('token') ?? ''
    return {
      kind: 'stream',
      url: wsUrl,
      contentType: 'application/json',
      body: JSON.stringify({
        url: wsUrl,
        custom_parameters: { token, call_sid: ctx.providerCallSid },
      }),
    }
  }

  buildTransferResponse(_ctx: IncomingCallContext, to: E164): AnswerInstruction {
    return {
      kind: 'transfer',
      to,
      contentType: 'application/json',
      body: JSON.stringify({ transfer: { to } }),
    }
  }

  decodeInbound(raw: string, session: MediaSessionRef, elapsedMs: number): InboundEvent {
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return { kind: 'ignored', why: 'not json' }
    }
    const parsed = inboundSchema.safeParse(json)
    if (!parsed.success) return { kind: 'ignored', why: 'unrecognised frame' }
    const frame = parsed.data

    switch (frame.event) {
      case 'connected':
        return { kind: 'connected' }

      case 'start': {
        const streamSid = frame.start.stream_sid ?? frame.stream_sid
        return {
          kind: 'start',
          streamSid,
          context: {
            from: normaliseExotelNumber(frame.start.from),
            to: normaliseExotelNumber(frame.start.to),
            providerCallSid: frame.start.call_sid,
            raw: frame.start.custom_parameters ?? {},
          },
        }
      }

      case 'media': {
        const bytes = decodeBase64(frame.media.payload)
        // Exotel's own timestamp is milliseconds since stream start, as a string. Trust
        // it when it parses — it is the provider's view of the media timeline and the
        // jitter buffer needs the sender's clock, not ours.
        const stamped = Number(frame.media.timestamp)
        const timestampMs = Number.isFinite(stamped) ? stamped : elapsedMs
        return {
          kind: 'audio',
          frame: { pcm: pcm16FromBytes(bytes), sampleRate: 8000, timestampMs },
        }
      }

      case 'dtmf':
        return { kind: 'dtmf', digit: frame.dtmf.digit }

      case 'mark':
        return { kind: 'mark', name: frame.mark.name }

      case 'stop':
        return { kind: 'stop', reason: frame.stop?.reason ?? null }

      default:
        return { kind: 'ignored', why: `unhandled event on ${session.callId}` }
    }
  }

  encodeSamples(pcm: Int16Array): Uint8Array {
    return bytesFromPcm16(pcm)
  }

  encodeOutboundAudio(bytes: Uint8Array, session: MediaSessionRef): string | null {
    if (session.streamSid === null) return null
    if (bytes.byteLength % this.audioSpec.frameBytes !== 0) {
      throw new Error(
        `outbound payload of ${bytes.byteLength} bytes is not a multiple of ${this.audioSpec.frameBytes}`,
      )
    }
    if (bytes.byteLength >= this.audioSpec.maxPayloadBytes) {
      throw new Error(`outbound payload of ${bytes.byteLength} bytes exceeds the Exotel limit`)
    }
    return JSON.stringify({
      event: 'media',
      stream_sid: session.streamSid,
      media: { payload: encodeBase64(bytes) },
    })
  }

  buildClearFrame(session: MediaSessionRef): string | null {
    if (session.streamSid === null) return null
    return JSON.stringify({ event: 'clear', stream_sid: session.streamSid })
  }

  buildMarkFrame(session: MediaSessionRef, name: string): string | null {
    if (session.streamSid === null) return null
    return JSON.stringify({ event: 'mark', stream_sid: session.streamSid, mark: { name } })
  }

  async transferCall(providerCallSid: string, to: E164): Promise<void> {
    await this.callApi(`Calls/${encodeURIComponent(providerCallSid)}.json`, {
      Url: `http://my.exotel.com/${this.options.sid ?? ''}/exoml/start_voice/transfer`,
      To: to,
    })
  }

  async hangup(providerCallSid: string): Promise<void> {
    await this.callApi(`Calls/${encodeURIComponent(providerCallSid)}.json`, { Status: 'completed' })
  }

  private async callApi(path: string, form: Record<string, string>): Promise<void> {
    const { sid, apiKey, apiToken } = this.options
    if (sid === undefined || apiKey === undefined || apiToken === undefined) {
      throw new Error('ExotelProvider needs EXOTEL_SID, EXOTEL_API_KEY and EXOTEL_API_TOKEN')
    }
    const subdomain = this.options.subdomain ?? 'api.exotel.com'
    const doFetch = this.options.fetchImpl ?? fetch
    const auth = Buffer.from(`${apiKey}:${apiToken}`).toString('base64')

    const response = await doFetch(`https://${subdomain}/v1/Accounts/${sid}/${path}`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${auth}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form).toString(),
    })
    if (!response.ok) {
      throw new Error(`Exotel API ${path} failed with ${response.status}`)
    }
  }
}
