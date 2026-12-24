/**
 * The short-lived JWT that authenticates a media socket.
 *
 * `apps/web` mints it in the answer webhook; `apps/voice` verifies it when the provider
 * opens the WebSocket. It carries `business_id` and `call_id` and lives for 60 seconds.
 *
 * VOICE.md §2.3 explains why this is the entire authentication story: Exotel opens the
 * socket from its own infrastructure, so there is no browser origin to trust and no
 * cookie to read. The token is the whole thing, which is exactly why it expires in a
 * minute — it is used once, immediately, and a leaked one is worthless by the time
 * anybody could replay it.
 *
 * HS256 by hand rather than a JWT library, deliberately. This verifies one algorithm
 * with one key; a general-purpose library brings the `alg: none` and algorithm-confusion
 * families of bug along with it, and none of the flexibility is wanted here.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

export const CALL_TOKEN_AUDIENCE = 'nova-voice'
export const DEFAULT_TOKEN_TTL_SECONDS = 60

const headerSchema = z.object({ alg: z.literal('HS256'), typ: z.literal('JWT') })

const claimsSchema = z.object({
  aud: z.literal(CALL_TOKEN_AUDIENCE),
  business_id: z.string().uuid(),
  call_id: z.string().uuid(),
  provider: z.enum(['mock', 'exotel', 'twilio', 'plivo']),
  provider_call_sid: z.string().min(1),
  /** Cross-checked against the provider's `start` event. VOICE.md §2.3. */
  from: z.string().min(1),
  to: z.string().min(1),
  iat: z.number().int(),
  exp: z.number().int(),
  jti: z.string().min(1),
})

export type CallTokenClaims = z.infer<typeof claimsSchema>

export interface IssueCallTokenInput {
  readonly businessId: string
  readonly callId: string
  readonly provider: CallTokenClaims['provider']
  readonly providerCallSid: string
  readonly from: string
  readonly to: string
  readonly ttlSeconds?: number
  readonly now?: Date
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function issueCallToken(secret: string, input: IssueCallTokenInput): string {
  const issuedAt = Math.floor((input.now?.getTime() ?? Date.now()) / 1000)
  const claims: CallTokenClaims = {
    aud: CALL_TOKEN_AUDIENCE,
    business_id: input.businessId,
    call_id: input.callId,
    provider: input.provider,
    provider_call_sid: input.providerCallSid,
    from: input.from,
    to: input.to,
    iat: issuedAt,
    exp: issuedAt + (input.ttlSeconds ?? DEFAULT_TOKEN_TTL_SECONDS),
    jti: `${input.callId}:${issuedAt}`,
  }
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = base64Url(JSON.stringify(claims))
  return `${header}.${body}.${sign(secret, `${header}.${body}`)}`
}

export type CallTokenFailure =
  | 'malformed'
  | 'bad_header'
  | 'bad_signature'
  | 'bad_claims'
  | 'expired'

export type CallTokenResult =
  | { readonly ok: true; readonly claims: CallTokenClaims }
  | { readonly ok: false; readonly reason: CallTokenFailure }

/**
 * Verifies signature, then shape, then expiry — in that order.
 *
 * Signature first is not an aesthetic choice: parsing claims from an unverified token
 * means running the Zod schema over attacker-controlled JSON, and a Zod schema is a
 * bigger attack surface than one HMAC comparison.
 */
export function verifyCallToken(
  secret: string,
  token: string,
  options: { readonly now?: Date; readonly clockSkewSeconds?: number } = {},
): CallTokenResult {
  const parts = token.split('.')
  if (parts.length !== 3) return { ok: false, reason: 'malformed' }
  const [header, body, signature] = parts as [string, string, string]

  const expected = sign(secret, `${header}.${body}`)
  const given = Buffer.from(signature)
  const wanted = Buffer.from(expected)
  if (given.byteLength !== wanted.byteLength || !timingSafeEqual(given, wanted)) {
    return { ok: false, reason: 'bad_signature' }
  }

  let decodedHeader: unknown
  let decodedBody: unknown
  try {
    decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))
    decodedBody = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }

  if (!headerSchema.safeParse(decodedHeader).success) return { ok: false, reason: 'bad_header' }

  const claims = claimsSchema.safeParse(decodedBody)
  if (!claims.success) return { ok: false, reason: 'bad_claims' }

  const now = Math.floor((options.now?.getTime() ?? Date.now()) / 1000)
  if (claims.data.exp + (options.clockSkewSeconds ?? 5) < now) {
    return { ok: false, reason: 'expired' }
  }
  return { ok: true, claims: claims.data }
}
