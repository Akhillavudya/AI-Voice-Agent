/**
 * "Call my phone" — the button that rings the owner's own number so they can hear the
 * receptionist before a customer does.
 *
 * DEVIATION, stated rather than hidden. `TelephonyProvider` has no origination method:
 * the product is inbound-only by design (MASTER-PLAN 1.4, TRAI/DLT), and adding
 * `placeCall` to the interface every media path implements would put an outbound
 * capability in the one place it must never be reachable from — a live call. So this
 * lives here, in the web app, as a single-purpose call to the account owner's own
 * number, triggered by that owner, from a page only they can open.
 *
 * That framing is also what keeps it outside DLT: it is not a commercial call to a
 * third party, it is the account holder dialling themselves to test their own service.
 *
 * In mock mode there is no phone company, so the honest equivalent is the browser call
 * page the voice server serves — a real microphone, a real conversation, a real row in
 * the database, and no API keys (CLAUDE.md #5).
 */

import { z } from 'zod'
import { getEnv } from '@nova/config'

export type TestCallResult =
  | { readonly kind: 'browser'; readonly url: string }
  | { readonly kind: 'ringing'; readonly to: string; readonly providerRef: string | null }
  | { readonly kind: 'unconfigured'; readonly missing: string; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string }

/** The Exotel flow the inbound number already points at. Optional, hence read here. */
const exotelFlowSchema = z.string().url().optional()

export async function placeTestCall(input: {
  readonly to: string
  readonly callerId: string | null
}): Promise<TestCallResult> {
  let env
  try {
    env = getEnv()
  } catch {
    return {
      kind: 'unconfigured',
      missing: 'environment',
      message: 'The server environment is not valid, so no call can be placed.',
    }
  }

  if (env.isMock) {
    return { kind: 'browser', url: `${env.VOICE_PUBLIC_URL}/dev/call` }
  }

  if (env.providers.telephony === 'twilio') {
    return callViaTwilio({
      to: input.to,
      from: input.callerId,
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      answerUrl: `${env.APP_URL}/api/webhooks/voice/twilio`,
    })
  }

  if (env.providers.telephony === 'exotel') {
    const flowUrl = exotelFlowSchema.safeParse(process.env['EXOTEL_FLOW_URL'])
    if (!flowUrl.success || flowUrl.data === undefined) {
      return {
        kind: 'unconfigured',
        missing: 'EXOTEL_FLOW_URL',
        message:
          'Set EXOTEL_FLOW_URL to the App Bazaar flow your inbound number uses. Exotel needs a flow to connect the second leg to, and reusing the inbound one means the test hears exactly what a customer hears.',
      }
    }

    return callViaExotel({
      to: input.to,
      callerId: input.callerId,
      flowUrl: flowUrl.data,
      sid: env.EXOTEL_SID,
      apiKey: env.EXOTEL_API_KEY,
      apiToken: env.EXOTEL_API_TOKEN,
      subdomain: env.EXOTEL_SUBDOMAIN,
    })
  }

  return {
    kind: 'unconfigured',
    missing: 'TELEPHONY_PROVIDER',
    message: `Test calls are not implemented for ${env.providers.telephony}.`,
  }
}

async function callViaTwilio(input: {
  to: string
  from: string | null
  accountSid: string | undefined
  authToken: string | undefined
  answerUrl: string
}): Promise<TestCallResult> {
  if (
    input.accountSid === undefined ||
    input.authToken === undefined ||
    input.from === null
  ) {
    return {
      kind: 'unconfigured',
      missing: 'TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / a phone number',
      message: 'Add your Twilio credentials and connect a number before testing a call.',
    }
  }

  const body = new URLSearchParams({ To: input.to, From: input.from, Url: input.answerUrl })
  const auth = Buffer.from(`${input.accountSid}:${input.authToken}`).toString('base64')

  try {
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(input.accountSid)}/Calls.json`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${auth}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      },
    )

    if (!response.ok) {
      return { kind: 'failed', message: `Twilio refused the call (${response.status}).` }
    }

    const json: unknown = await response.json()
    const sid =
      typeof json === 'object' && json !== null && typeof (json as { sid?: unknown }).sid === 'string'
        ? (json as { sid: string }).sid
        : null
    return { kind: 'ringing', to: input.to, providerRef: sid }
  } catch {
    return { kind: 'failed', message: 'Could not reach Twilio.' }
  }
}

async function callViaExotel(input: {
  to: string
  callerId: string | null
  flowUrl: string
  sid: string | undefined
  apiKey: string | undefined
  apiToken: string | undefined
  subdomain: string | undefined
}): Promise<TestCallResult> {
  if (
    input.sid === undefined ||
    input.apiKey === undefined ||
    input.apiToken === undefined ||
    input.callerId === null
  ) {
    return {
      kind: 'unconfigured',
      missing: 'EXOTEL_SID / EXOTEL_API_KEY / EXOTEL_API_TOKEN / a phone number',
      message: 'Add your Exotel credentials and connect a number before testing a call.',
    }
  }

  const subdomain = input.subdomain ?? 'api.exotel.com'
  const auth = Buffer.from(`${input.apiKey}:${input.apiToken}`).toString('base64')
  const body = new URLSearchParams({
    From: input.to,
    CallerId: input.callerId,
    Url: input.flowUrl,
  })

  try {
    const response = await fetch(
      `https://${subdomain}/v1/Accounts/${encodeURIComponent(input.sid)}/Calls/connect.json`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${auth}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body,
      },
    )

    if (!response.ok) {
      return { kind: 'failed', message: `Exotel refused the call (${response.status}).` }
    }

    return { kind: 'ringing', to: input.to, providerRef: null }
  } catch {
    return { kind: 'failed', message: 'Could not reach Exotel.' }
  }
}
