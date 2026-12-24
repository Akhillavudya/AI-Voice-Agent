/**
 * `EscalationPort`, implemented against a live media socket.
 *
 * The three things that end an AI's involvement in a call. `packages/agent` declares the
 * interface and `packages/db` deliberately does not implement it: transferring a call is
 * something a media server does with a socket, not something a database does.
 *
 * Two rules the tool handlers depend on and this is the only place that can honour:
 *
 *   - **`transferring: false` is a real answer.** After hours, or with no escalation
 *     number configured, there is nobody to transfer to. Saying so lets the agent offer
 *     voicemail instead of dropping the caller mid-sentence — which is why
 *     `ConversationRunner` treats a non-transferring transfer as *not* terminal.
 *   - **The description never contains the number.** "the front desk", not
 *     "+919876543210". Reading it out leaks a staff member's mobile to whoever called.
 */

import type {
  EscalationPort,
  TransferOutcome,
  VoicemailOutcome,
} from '@nova/agent'
import type { E164, TelephonyProvider } from '@nova/providers/telephony'
import type { Logger } from '../log'

export interface EscalationOptions {
  readonly provider: TelephonyProvider
  readonly providerCallSid: string
  readonly escalationNumber: E164 | null
  /** `ESCALATION_FALLBACK_NUMBER`. The platform's own line, when a tenant configured none. */
  readonly fallbackNumber: E164 | null
  readonly voicemailMessage: string
  readonly logger: Logger
  /** Called when a transfer actually begins, so the session can move its state machine. */
  readonly onTransferStarted: (to: E164, reason: string) => Promise<void>
  readonly onVoicemailStarted: (reason: string) => Promise<void>
  readonly onCallEnded: (reason: string, closingLine: string | null) => Promise<void>
}

export class MediaEscalation implements EscalationPort {
  /** What actually happened, for the dev page and for the session's end-of-call record. */
  readonly events: { kind: 'transfer' | 'voicemail' | 'end'; reason: string }[] = []

  constructor(private readonly options: EscalationOptions) {}

  private get destination(): E164 | null {
    return this.options.escalationNumber ?? this.options.fallbackNumber
  }

  async transfer(
    _businessId: string,
    input: { readonly callId: string; readonly reason: string; readonly contextSummary: string },
  ): Promise<TransferOutcome> {
    const to = this.destination
    if (to === null) {
      this.options.logger.warn('transfer requested with no destination', {
        reason: input.reason,
      })
      // Not a throw and not a lie: the agent needs to know so it can offer a message.
      return { transferring: false, toDescription: null, fallback: 'voicemail' }
    }

    this.events.push({ kind: 'transfer', reason: input.reason })
    await this.options.onTransferStarted(to, input.reason)
    try {
      await this.options.provider.transferCall(this.options.providerCallSid, to)
    } catch (error: unknown) {
      this.options.logger.error('transfer failed at the provider', {
        reason: input.reason,
        error: String(error),
      })
      return { transferring: false, toDescription: null, fallback: 'voicemail' }
    }

    return { transferring: true, toDescription: 'the team', fallback: null }
  }

  async voicemail(
    _businessId: string,
    input: { readonly callId: string; readonly reason: string },
  ): Promise<VoicemailOutcome> {
    this.events.push({ kind: 'voicemail', reason: input.reason })
    await this.options.onVoicemailStarted(input.reason)
    return { recording: true, promptToSpeak: this.options.voicemailMessage }
  }

  async endCall(
    _businessId: string,
    input: {
      readonly callId: string
      readonly reason: string
      readonly closingLine: string | null
    },
  ): Promise<void> {
    this.events.push({ kind: 'end', reason: input.reason })
    await this.options.onCallEnded(input.reason, input.closingLine)
  }
}
