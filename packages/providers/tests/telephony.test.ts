/**
 * The wire format, and the call token that guards it.
 *
 * The assertions here are the numbers in VOICE.md §2, plus the two failures that are
 * invisible at runtime: an outbound frame with no `stream_sid` (silently dropped by
 * Exotel, presents as a mute agent) and a payload that is not a 320-byte multiple.
 */

import { describe, expect, it } from 'vitest'
import {
  ExotelProvider,
  MockTelephonyProvider,
  TwilioProvider,
  issueCallToken,
  normaliseExotelNumber,
  outboundChunkBytes,
  twilioSignature,
  verifyCallToken,
  type MediaSessionRef,
  type RawRequest,
} from '../src/telephony/index'
import { bytesFromPcm16, encodeBase64, mulawEncode } from '../src/audio/index'

const SECRET = 'a-secret-that-is-at-least-32-characters-long'
const BUSINESS = '11111111-1111-4111-8111-111111111111'
const CALL = '22222222-2222-4222-8222-222222222222'

function session(streamSid: string | null = 'stream-abc'): MediaSessionRef {
  return { callId: CALL, providerCallSid: 'sid-1', streamSid, from: '+919876543210', to: '+918012345678' }
}

function request(overrides: Partial<RawRequest> = {}): RawRequest {
  return {
    method: 'POST',
    url: 'https://nova.example/api/webhooks/voice/exotel',
    headers: {},
    query: {},
    body: {},
    ...overrides,
  }
}

/* ------------------------------------------------------------- call token */

describe('call token', () => {
  const input = {
    businessId: BUSINESS,
    callId: CALL,
    provider: 'exotel' as const,
    providerCallSid: 'sid-1',
    from: '+919876543210',
    to: '+918012345678',
  }

  it('round-trips the claims apps/voice needs', () => {
    const result = verifyCallToken(SECRET, issueCallToken(SECRET, input))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.claims.business_id).toBe(BUSINESS)
    expect(result.claims.call_id).toBe(CALL)
    expect(result.claims.from).toBe('+919876543210')
  })

  it('rejects a token signed with a different secret', () => {
    const token = issueCallToken('another-secret-of-at-least-32-characters!', input)
    expect(verifyCallToken(SECRET, token)).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('rejects a tampered payload', () => {
    const token = issueCallToken(SECRET, input)
    const [header, body, signature] = token.split('.') as [string, string, string]
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >
    claims['business_id'] = '33333333-3333-4333-8333-333333333333'
    const forged = Buffer.from(JSON.stringify(claims)).toString('base64url')
    expect(verifyCallToken(SECRET, `${header}.${forged}.${signature}`).ok).toBe(false)
  })

  it('expires, which is the whole reason it is allowed to be the only credential', () => {
    const issuedAt = new Date('2026-08-24T09:00:00Z')
    const token = issueCallToken(SECRET, { ...input, ttlSeconds: 60, now: issuedAt })
    expect(verifyCallToken(SECRET, token, { now: new Date('2026-08-24T09:00:30Z') }).ok).toBe(true)
    expect(verifyCallToken(SECRET, token, { now: new Date('2026-08-24T09:02:00Z') })).toEqual({
      ok: false,
      reason: 'expired',
    })
  })

  it('refuses an unsigned token', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    const body = Buffer.from(JSON.stringify({ business_id: BUSINESS })).toString('base64url')
    expect(verifyCallToken(SECRET, `${header}.${body}.`).ok).toBe(false)
  })
})

/* ----------------------------------------------------------------- Exotel */

describe('ExotelProvider', () => {
  const provider = new ExotelProvider()

  it('has the numbers from VOICE.md 2.1', () => {
    expect(provider.audioSpec).toMatchObject({
      sampleRate: 8000,
      encoding: 'pcm16',
      frameBytes: 320,
      outboundChunkMs: 100,
      maxPayloadBytes: 100_000,
    })
    // 100 ms = 1,600 bytes = 5 x 320.
    expect(outboundChunkBytes(provider.audioSpec)).toBe(1600)
  })

  it('normalises the three shapes Exotel sends numbers in', () => {
    expect(normaliseExotelNumber('+919876543210')).toBe('+919876543210')
    expect(normaliseExotelNumber('9876543210')).toBe('+919876543210')
    expect(normaliseExotelNumber('09876543210')).toBe('+919876543210')
  })

  it('parses the start event and hands back the JWT from custom_parameters', () => {
    const event = provider.decodeInbound(
      JSON.stringify({
        event: 'start',
        sequence_number: 1,
        stream_sid: 'abcdef',
        start: {
          stream_sid: 'abcdef',
          call_sid: 'call-1',
          account_sid: 'acct',
          from: '+919876543210',
          to: '+918012345678',
          custom_parameters: { token: 'the-jwt' },
          media_format: { encoding: 'audio/x-l16', sample_rate: 8000, bit_rate: '128kbps' },
        },
      }),
      session(null),
      0,
    )
    expect(event.kind).toBe('start')
    if (event.kind !== 'start') return
    expect(event.streamSid).toBe('abcdef')
    expect(event.context.from).toBe('+919876543210')
    expect(event.context.raw['token']).toBe('the-jwt')
  })

  it('decodes a 320-byte media frame into 160 samples at 8 kHz', () => {
    const pcm = new Int16Array(160).fill(1234)
    const event = provider.decodeInbound(
      JSON.stringify({
        event: 'media',
        stream_sid: 'abcdef',
        media: { chunk: 1, timestamp: '20', payload: encodeBase64(bytesFromPcm16(pcm)) },
      }),
      session(),
      999,
    )
    expect(event.kind).toBe('audio')
    if (event.kind !== 'audio') return
    expect(event.frame.pcm.length).toBe(160)
    expect(event.frame.sampleRate).toBe(8000)
    // The provider's own timeline wins over our elapsed clock.
    expect(event.frame.timestampMs).toBe(20)
  })

  it('treats keepalives as recognised-but-ignored rather than as errors', () => {
    expect(provider.decodeInbound('{"event":"connected"}', session(), 0).kind).toBe('connected')
    expect(provider.decodeInbound('not json', session(), 0).kind).toBe('ignored')
    expect(provider.decodeInbound('{"event":"nonsense"}', session(), 0).kind).toBe('ignored')
  })

  it('echoes stream_sid on every outbound frame', () => {
    const encoded = provider.encodeOutboundAudio(new Uint8Array(1600), session())
    expect(JSON.parse(encoded as string)).toMatchObject({
      event: 'media',
      stream_sid: 'stream-abc',
    })
    expect(JSON.parse(provider.buildClearFrame(session()) as string)).toEqual({
      event: 'clear',
      stream_sid: 'stream-abc',
    })
  })

  it('refuses to send before the start event has supplied a stream_sid', () => {
    // A frame without it is silently dropped by Exotel; returning null makes that
    // visible here instead of at 2am.
    expect(provider.encodeOutboundAudio(new Uint8Array(1600), session(null))).toBeNull()
    expect(provider.buildClearFrame(session(null))).toBeNull()
  })

  it('refuses a payload that is not a multiple of 320 bytes', () => {
    expect(() => provider.encodeOutboundAudio(new Uint8Array(1000), session())).toThrow(/320/)
  })

  it('refuses a payload at the 100 KB limit', () => {
    expect(() => provider.encodeOutboundAudio(new Uint8Array(102_400), session())).toThrow(/limit/)
  })

  it('fails the webhook closed when the shared secret does not match', () => {
    const guarded = new ExotelProvider({ webhookSecret: 'shhh' })
    expect(guarded.verifyWebhook(request({ query: { secret: 'shhh' } }))).toBe(true)
    expect(guarded.verifyWebhook(request({ query: { secret: 'nope' } }))).toBe(false)
    expect(guarded.verifyWebhook(request())).toBe(false)
  })

  it('answers with the socket URL and repeats the token in custom_parameters', () => {
    const ctx = provider.parseIncomingCall(
      request({ body: { CallSid: 'call-1', From: '9876543210', To: '8012345678' } }),
    )
    expect(ctx.from).toBe('+919876543210')
    const answer = provider.buildAnswerResponse(ctx, 'wss://voice.nova.example/call?token=abc')
    expect(answer.kind).toBe('stream')
    expect(JSON.parse(answer.body)).toEqual({
      url: 'wss://voice.nova.example/call?token=abc',
      custom_parameters: { token: 'abc', call_sid: 'call-1' },
    })
  })
})

/* ----------------------------------------------------------------- Twilio */

describe('TwilioProvider', () => {
  const provider = new TwilioProvider()

  it('is mu-law at 160 bytes per 20 ms', () => {
    expect(provider.audioSpec).toMatchObject({ encoding: 'mulaw', frameBytes: 160 })
    expect(outboundChunkBytes(provider.audioSpec)).toBe(800)
  })

  it('decodes mu-law media into PCM16', () => {
    const pcm = new Int16Array([0, 4000, -4000, 12000])
    const event = provider.decodeInbound(
      JSON.stringify({
        event: 'media',
        streamSid: 's',
        media: { track: 'inbound', timestamp: '40', payload: encodeBase64(mulawEncode(pcm)) },
      }),
      session(),
      0,
    )
    expect(event.kind).toBe('audio')
    if (event.kind !== 'audio') return
    expect(event.frame.pcm.length).toBe(4)
    expect(Math.abs((event.frame.pcm[1] ?? 0) - 4000)).toBeLessThan(200)
  })

  it('returns TwiML that connects a stream and passes the token', () => {
    const ctx = provider.parseIncomingCall(
      request({ body: { CallSid: 'CA1', From: '+15551234567', To: '+15557654321' } }),
    )
    const answer = provider.buildAnswerResponse(ctx, 'wss://voice.nova.example/call?token=xyz')
    expect(answer.contentType).toBe('text/xml')
    expect(answer.body).toContain('<Stream url="wss://voice.nova.example/call?token=xyz">')
    expect(answer.body).toContain('<Parameter name="token" value="xyz"/>')
  })

  it('verifies the real X-Twilio-Signature construction', () => {
    const token = 'twilio-auth-token'
    const url = 'https://nova.example/api/webhooks/voice/twilio'
    const body = { CallSid: 'CA1', From: '+15551234567', To: '+15557654321' }
    const guarded = new TwilioProvider({ authToken: token, webhookUrl: url })
    const signature = twilioSignature(token, url, body)

    expect(
      guarded.verifyWebhook(request({ url, body, headers: { 'x-twilio-signature': signature } })),
    ).toBe(true)
    expect(
      guarded.verifyWebhook(request({ url, body, headers: { 'x-twilio-signature': 'wrong' } })),
    ).toBe(false)
    expect(guarded.verifyWebhook(request({ url, body }))).toBe(false)
  })
})

/* ------------------------------------------------------------------- mock */

describe('MockTelephonyProvider', () => {
  const provider = new MockTelephonyProvider()

  it('runs at 16 kHz so the resampler meets a non-integer ratio in development', () => {
    expect(provider.audioSpec).toMatchObject({ sampleRate: 16000, frameBytes: 640 })
    expect(outboundChunkBytes(provider.audioSpec)).toBe(3200)
  })

  it('emits the same event shapes as Exotel', () => {
    const start = provider.decodeInbound(
      JSON.stringify({
        event: 'start',
        stream_sid: 'dev-1',
        start: {
          call_sid: 'dev-call',
          from: '+919876543210',
          to: '+918012345678',
          custom_parameters: { token: 'jwt' },
          media_format: { encoding: 'audio/x-l16', sample_rate: 16000 },
        },
      }),
      session(null),
      0,
    )
    expect(start.kind).toBe('start')

    const audio = provider.decodeInbound(
      JSON.stringify({
        event: 'media',
        stream_sid: 'dev-1',
        media: { timestamp: '60', payload: encodeBase64(bytesFromPcm16(new Int16Array(320))) },
      }),
      session('dev-1'),
      0,
    )
    expect(audio.kind).toBe('audio')
    if (audio.kind !== 'audio') return
    expect(audio.frame.sampleRate).toBe(16000)
    expect(audio.frame.pcm.length).toBe(320)
  })

  it('records transfers so the failure ladder is assertable without a PSTN', () => {
    void provider.transferCall('dev-call', '+919999999999')
    expect(provider.transfers).toEqual([{ providerCallSid: 'dev-call', to: '+919999999999' }])
  })
})
