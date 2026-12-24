/**
 * `MockTelephonyProvider` — the browser at `/dev/call`, speaking Exotel's envelope.
 *
 * VOICE.md §8: this is not a toy. It is the demo, the test rig, the onboarding path for
 * every future developer, and the thing that makes `PROVIDER_MODE=mock` a real claim.
 *
 * It emits the same events in the same shapes as Exotel — `connected`, `start`, `media`,
 * `mark`, `dtmf`, `stop`, base64 payloads, an echoed `stream_sid` — so that `CallSession`
 * genuinely cannot tell them apart. If the mock ever needs a code path Exotel does not,
 * the abstraction is wrong, which is why the dev page's *typed* caller text goes over a
 * separate HTTP endpoint rather than being smuggled into the media socket as a new event.
 *
 * The one deliberate difference is the sample rate: 16 kHz, not 8 kHz. Telephony is 8 k
 * and the engine wants 24 k, so a mock at 8 k would make the resampler a 1:3 integer
 * ratio in development and hide the fractional case. At 16 kHz the ratio is 2:3 both
 * ways, which exercises the polyphase machinery properly (VOICE.md §2.4).
 */

import { z } from 'zod'
import { bytesFromPcm16, decodeBase64, encodeBase64, pcm16FromBytes } from '../audio/pcm'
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

/** 16 kHz PCM16: 640 bytes = 320 samples = 20 ms. 100 ms out = 3,200 bytes. */
export const MOCK_AUDIO_SPEC: AudioSpec = {
  sampleRate: 16000,
  encoding: 'pcm16',
  frameMs: 20,
  frameBytes: 640,
  outboundChunkMs: 100,
  maxPayloadBytes: 100_000,
}

const inboundSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('connected'), protocol: z.string().optional() }),
  z.object({
    event: z.literal('start'),
    stream_sid: z.string().min(1),
    start: z.object({
      stream_sid: z.string().optional(),
      call_sid: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      custom_parameters: z.record(z.string()).optional(),
      media_format: z
        .object({
          encoding: z.string(),
          sample_rate: z.union([z.number(), z.string()]).optional(),
        })
        .optional(),
    }),
  }),
  z.object({
    event: z.literal('media'),
    stream_sid: z.string().optional(),
    media: z.object({
      chunk: z.union([z.number(), z.string()]).optional(),
      timestamp: z.union([z.number(), z.string()]).optional(),
      payload: z.string(),
    }),
  }),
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
    stop: z.object({ reason: z.string().optional() }).optional(),
  }),
])

const answerWebhookSchema = z.object({
  CallSid: z.string().min(1),
  From: z.string().min(1),
  To: z.string().min(1),
})

export class MockTelephonyProvider implements TelephonyProvider {
  readonly name = 'mock' as const
  readonly audioSpec = MOCK_AUDIO_SPEC
  /** The dev page echoes marks, exactly as Exotel does, so `playedMs` is exact there too. */
  readonly echoesMarks = true

  readonly transfers: { providerCallSid: string; to: E164 }[] = []
  readonly hangups: string[] = []

  verifyWebhook(): boolean {
    return true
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

  buildAnswerResponse(ctx: IncomingCallContext, wsUrl: string): AnswerInstruction {
    const url = new URL(wsUrl)
    return {
      kind: 'stream',
      url: wsUrl,
      contentType: 'application/json',
      body: JSON.stringify({
        url: wsUrl,
        custom_parameters: {
          token: url.searchParams.get('token') ?? '',
          call_sid: ctx.providerCallSid,
        },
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

  decodeInbound(raw: string, _session: MediaSessionRef, elapsedMs: number): InboundEvent {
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
          streamSid: frame.start.stream_sid ?? frame.stream_sid,
          context: {
            from: frame.start.from,
            to: frame.start.to,
            providerCallSid: frame.start.call_sid,
            raw: frame.start.custom_parameters ?? {},
          },
        }
      case 'media': {
        const stamped = Number(frame.media.timestamp)
        return {
          kind: 'audio',
          frame: {
            pcm: pcm16FromBytes(decodeBase64(frame.media.payload)),
            sampleRate: 16000,
            timestampMs: Number.isFinite(stamped) ? stamped : elapsedMs,
          },
        }
      }
      case 'dtmf':
        return { kind: 'dtmf', digit: frame.dtmf.digit }
      case 'mark':
        return { kind: 'mark', name: frame.mark.name }
      case 'stop':
        return { kind: 'stop', reason: frame.stop?.reason ?? null }
      default:
        return { kind: 'ignored', why: 'unhandled event' }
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

  /**
   * There is no PSTN to transfer to, so the mock records the attempt.
   *
   * That is not a stub: the eval harness and the `/dev/call` page both assert on it, and
   * "did the failure ladder actually reach a human" is exactly the thing Phase 4's
   * verification asks.
   */
  async transferCall(providerCallSid: string, to: E164): Promise<void> {
    this.transfers.push({ providerCallSid, to })
    return Promise.resolve()
  }

  async hangup(providerCallSid: string): Promise<void> {
    this.hangups.push(providerCallSid)
    return Promise.resolve()
  }
}
