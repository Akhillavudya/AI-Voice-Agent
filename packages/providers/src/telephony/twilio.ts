/**
 * Twilio Media Streams — international only (ADR-003), same interface.
 *
 * Two differences from Exotel and that is the whole file: mu-law instead of slin, so
 * 160 bytes per 20 ms rather than 320, and TwiML instead of JSON on the answer webhook.
 * Everything downstream of `decodeInbound` cannot tell which provider is on the wire,
 * which is the property the interface exists to buy.
 *
 * Webhook verification is the real `X-Twilio-Signature` scheme: HMAC-SHA1 over the full
 * URL with the POST parameters appended in sorted order. It is old and it is odd, and it
 * is what Twilio actually sends.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { decodeBase64, encodeBase64 } from '../audio/pcm'
import { mulawDecode, mulawEncode } from '../audio/mulaw'
import type {
  AnswerInstruction,
  AudioSpec,
  E164,
  InboundEvent,
  IncomingCallContext,
  MediaSessionRef,
  RawRequest,
  TelephonyProvider,
} from './types'

export const TWILIO_AUDIO_SPEC: AudioSpec = {
  sampleRate: 8000,
  encoding: 'mulaw',
  frameMs: 20,
  frameBytes: 160,
  outboundChunkMs: 100,
  maxPayloadBytes: 64_000,
}

const inboundSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('connected'), protocol: z.string().optional() }),
  z.object({
    event: z.literal('start'),
    streamSid: z.string().min(1),
    start: z.object({
      streamSid: z.string().optional(),
      callSid: z.string().min(1),
      customParameters: z.record(z.string()).optional(),
      mediaFormat: z
        .object({ encoding: z.string(), sampleRate: z.number(), channels: z.number() })
        .optional(),
    }),
  }),
  z.object({
    event: z.literal('media'),
    streamSid: z.string().optional(),
    media: z.object({
      track: z.string().optional(),
      chunk: z.string().optional(),
      timestamp: z.string().optional(),
      payload: z.string(),
    }),
  }),
  z.object({
    event: z.literal('dtmf'),
    streamSid: z.string().optional(),
    dtmf: z.object({ track: z.string().optional(), digit: z.string().min(1) }),
  }),
  z.object({
    event: z.literal('mark'),
    streamSid: z.string().optional(),
    mark: z.object({ name: z.string() }),
  }),
  z.object({ event: z.literal('stop'), streamSid: z.string().optional() }),
])

const answerWebhookSchema = z.object({
  CallSid: z.string().min(1),
  From: z.string().min(1),
  To: z.string().min(1),
})

export interface TwilioOptions {
  readonly accountSid?: string | undefined
  readonly authToken?: string | undefined
  /** The public URL Twilio was configured with. Signature verification needs it exactly. */
  readonly webhookUrl?: string | undefined
  readonly fetchImpl?: typeof fetch
}

/** The documented `X-Twilio-Signature` construction. */
export function twilioSignature(
  authToken: string,
  url: string,
  params: Readonly<Record<string, string>>,
): string {
  const sorted = Object.keys(params).sort()
  let payload = url
  for (const key of sorted) payload += key + (params[key] ?? '')
  return createHmac('sha1', authToken).update(payload, 'utf8').digest('base64')
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export class TwilioProvider implements TelephonyProvider {
  readonly name = 'twilio' as const
  readonly audioSpec = TWILIO_AUDIO_SPEC
  readonly echoesMarks = true

  constructor(private readonly options: TwilioOptions = {}) {}

  verifyWebhook(req: RawRequest): boolean {
    const { authToken, webhookUrl } = this.options
    if (authToken === undefined) return true
    const given = req.headers['x-twilio-signature']
    if (typeof given !== 'string') return false
    const expected = twilioSignature(authToken, webhookUrl ?? req.url, req.body)
    const a = Buffer.from(given)
    const b = Buffer.from(expected)
    return a.byteLength === b.byteLength && timingSafeEqual(a, b)
  }

  parseIncomingCall(req: RawRequest): IncomingCallContext {
    const source = { ...req.query, ...req.body }
    const parsed = answerWebhookSchema.parse(source)
    return {
      from: parsed.From,
      to: parsed.To,
      providerCallSid: parsed.CallSid,
      raw: source,
    }
  }

  buildAnswerResponse(_ctx: IncomingCallContext, wsUrl: string): AnswerInstruction {
    const url = new URL(wsUrl)
    const token = url.searchParams.get('token') ?? ''
    const body =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<Response><Connect><Stream url="${escapeXml(wsUrl)}">` +
      `<Parameter name="token" value="${escapeXml(token)}"/>` +
      `</Stream></Connect></Response>`
    return { kind: 'stream', url: wsUrl, contentType: 'text/xml', body }
  }

  buildTransferResponse(_ctx: IncomingCallContext, to: E164): AnswerInstruction {
    return {
      kind: 'transfer',
      to,
      contentType: 'text/xml',
      body:
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<Response><Dial>${escapeXml(to)}</Dial></Response>`,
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

      case 'start':
        return {
          kind: 'start',
          streamSid: frame.start.streamSid ?? frame.streamSid,
          context: {
            // Twilio's start event does not carry From/To. They came in on the webhook
            // and are already in the JWT, which is where the session reads them from.
            from: session.from ?? '',
            to: session.to ?? '',
            providerCallSid: frame.start.callSid,
            raw: frame.start.customParameters ?? {},
          },
        }

      case 'media': {
        const stamped = Number(frame.media.timestamp)
        return {
          kind: 'audio',
          frame: {
            pcm: mulawDecode(decodeBase64(frame.media.payload)),
            sampleRate: 8000,
            timestampMs: Number.isFinite(stamped) ? stamped : elapsedMs,
          },
        }
      }

      case 'dtmf':
        return { kind: 'dtmf', digit: frame.dtmf.digit }

      case 'mark':
        return { kind: 'mark', name: frame.mark.name }

      case 'stop':
        return { kind: 'stop', reason: null }

      default:
        return { kind: 'ignored', why: 'unhandled event' }
    }
  }

  encodeSamples(pcm: Int16Array): Uint8Array {
    return mulawEncode(pcm)
  }

  encodeOutboundAudio(bytes: Uint8Array, session: MediaSessionRef): string | null {
    if (session.streamSid === null) return null
    return JSON.stringify({
      event: 'media',
      streamSid: session.streamSid,
      media: { payload: encodeBase64(bytes) },
    })
  }

  buildClearFrame(session: MediaSessionRef): string | null {
    if (session.streamSid === null) return null
    return JSON.stringify({ event: 'clear', streamSid: session.streamSid })
  }

  buildMarkFrame(session: MediaSessionRef, name: string): string | null {
    if (session.streamSid === null) return null
    return JSON.stringify({ event: 'mark', streamSid: session.streamSid, mark: { name } })
  }

  async transferCall(providerCallSid: string, to: E164): Promise<void> {
    await this.callApi(providerCallSid, {
      Twiml: `<Response><Dial>${escapeXml(to)}</Dial></Response>`,
    })
  }

  async hangup(providerCallSid: string): Promise<void> {
    await this.callApi(providerCallSid, { Status: 'completed' })
  }

  private async callApi(callSid: string, form: Record<string, string>): Promise<void> {
    const { accountSid, authToken } = this.options
    if (accountSid === undefined || authToken === undefined) {
      throw new Error('TwilioProvider needs TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN')
    }
    const doFetch = this.options.fetchImpl ?? fetch
    const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64')
    const response = await doFetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls/${encodeURIComponent(callSid)}.json`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${auth}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(form).toString(),
      },
    )
    if (!response.ok) throw new Error(`Twilio API call failed with ${response.status}`)
  }
}
