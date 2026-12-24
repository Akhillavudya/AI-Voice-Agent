/**
 * The `TelephonyProvider` interface from VOICE.md §1.2.
 *
 * Everything provider-specific lives behind this. Swapping Exotel for Twilio is a config
 * change (`TELEPHONY_PROVIDER`), not a rewrite — and the reason `CallSession` can make
 * that claim is that it never sees a base64 string, a `stream_sid`, or a mu-law byte.
 */

import type { AudioFrame } from '../audio/types'

/** E.164, e.g. `+919876543210`. Same alias core uses; repeated so this file stands alone. */
export type E164 = string

export type TelephonyProviderName = 'mock' | 'exotel' | 'twilio' | 'plivo'

/**
 * The wire format a provider speaks. Data, not constants buried in one implementation:
 * the resampler, the framer, and the pacer are all configured from this.
 */
export interface AudioSpec {
  readonly sampleRate: 8000 | 16000
  readonly encoding: 'pcm16' | 'mulaw'
  /** 20 for every provider that matters. */
  readonly frameMs: number
  /** The multiple every outbound payload must be. 320 for Exotel slin. */
  readonly frameBytes: number
  /** Target outbound chunk. ~100 ms. */
  readonly outboundChunkMs: number
  readonly maxPayloadBytes: number
}

/** Enough of an HTTP request for a provider to verify and parse. No framework types. */
export interface RawRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly query: Readonly<Record<string, string>>
  /** Parsed form or JSON body, already flattened to strings. */
  readonly body: Readonly<Record<string, string>>
  /** The exact bytes, for signature verification. Providers that sign need this. */
  readonly rawBody?: string
}

export interface IncomingCallContext {
  readonly from: E164
  readonly to: E164
  readonly providerCallSid: string
  /** Provider-specific extras, already Zod-validated. Never passed to core. */
  readonly raw: Readonly<Record<string, string>>
}

/** What apps/web returns to the provider's answer webhook. */
export type AnswerInstruction =
  | { kind: 'stream'; url: string; contentType: 'application/json' | 'text/xml'; body: string }
  | { kind: 'transfer'; to: E164; contentType: 'application/json' | 'text/xml'; body: string }
  | {
      kind: 'play_and_hangup'
      audioUrl: string
      contentType: 'application/json' | 'text/xml'
      body: string
    }

/**
 * A live media socket, as the provider needs to see it.
 *
 * Just the identifiers: `streamSid` must be echoed on every outbound Exotel frame, and a
 * frame without it is *silently dropped*, which presents as "the agent is mute" with no
 * error anywhere.
 */
export interface MediaSessionRef {
  readonly callId: string
  readonly providerCallSid: string
  streamSid: string | null
  /** Set from the provider's `start` event; cross-checked against the JWT. */
  from: E164 | null
  to: E164 | null
}

/** What a decoded inbound message turned out to be. */
export type InboundEvent =
  | { readonly kind: 'connected' }
  | { readonly kind: 'start'; readonly streamSid: string; readonly context: IncomingCallContext }
  | { readonly kind: 'audio'; readonly frame: AudioFrame }
  | { readonly kind: 'dtmf'; readonly digit: string }
  | { readonly kind: 'mark'; readonly name: string }
  | { readonly kind: 'stop'; readonly reason: string | null }
  /** A frame that parsed but carries nothing we act on. Keeps the socket honest. */
  | { readonly kind: 'ignored'; readonly why: string }

export interface TelephonyProvider {
  readonly name: TelephonyProviderName
  readonly audioSpec: AudioSpec

  /** Fails closed. Signature / shared-secret check before anything is parsed. */
  verifyWebhook(req: RawRequest): boolean
  parseIncomingCall(req: RawRequest): IncomingCallContext
  buildAnswerResponse(ctx: IncomingCallContext, wsUrl: string): AnswerInstruction
  /** The spend guard tripped, or the AI is unavailable. Hand the call to a human. */
  buildTransferResponse(ctx: IncomingCallContext, to: E164): AnswerInstruction

  /**
   * Wire → an event. Returns `ignored` for control frames that carry no audio, never
   * `null`, so a caller cannot forget that keepalives exist.
   *
   * `elapsedMs` is the session clock, used when the provider's own timestamp is absent
   * or untrustworthy.
   */
  decodeInbound(raw: string, session: MediaSessionRef, elapsedMs: number): InboundEvent

  /** PCM16 → wire. Input is already at `audioSpec.sampleRate` and frame-aligned. */
  encodeOutboundAudio(bytes: Uint8Array, session: MediaSessionRef): string | null

  /** Convert PCM16 at the provider's sample rate into the provider's encoding. */
  encodeSamples(pcm: Int16Array): Uint8Array

  /** Barge-in step 2: drop everything already queued on the provider's side. */
  buildClearFrame(session: MediaSessionRef): string | null

  /** A playback fence. Echoed back when the audio before it has drained. */
  buildMarkFrame(session: MediaSessionRef, name: string): string | null

  /** True when the provider echoes marks, so `playedMs` can be exact. */
  readonly echoesMarks: boolean

  transferCall(providerCallSid: string, to: E164): Promise<void>
  hangup(providerCallSid: string): Promise<void>
}

/** The byte value silence encodes to in this provider's format. */
export function silenceByteFor(spec: AudioSpec): number {
  return spec.encoding === 'mulaw' ? 0xff : 0x00
}

/** Bytes of wire audio that carry one millisecond. */
export function wireBytesPerMs(spec: AudioSpec): number {
  const bytesPerSample = spec.encoding === 'mulaw' ? 1 : 2
  return (spec.sampleRate * bytesPerSample) / 1000
}

/** The outbound chunk size, rounded to a whole number of provider frames. */
export function outboundChunkBytes(spec: AudioSpec): number {
  const raw = wireBytesPerMs(spec) * spec.outboundChunkMs
  return Math.max(spec.frameBytes, Math.round(raw / spec.frameBytes) * spec.frameBytes)
}
