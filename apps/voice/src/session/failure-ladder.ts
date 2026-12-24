/**
 * The failure ladder, MASTER-PLAN 5.7. Never leave silence.
 *
 * | Level | Trigger                        | Behaviour                                     |
 * | ----- | ------------------------------ | --------------------------------------------- |
 * | 0     | Tool > 800 ms                  | Speak a filler                                |
 * | 1     | One tool error                 | Retry once, silently                          |
 * | 2     | Two tool errors, same intent   | Offer a callback -> create_lead               |
 * | 3     | Speech engine drops            | Hold audio, reconnect once, replay last 3 turns|
 * | 4     | Reconnect fails                | -> transfer_to_human                          |
 * | 5     | Transfer unavailable           | -> take_voicemail                             |
 * | 6     | Total failure                  | Static fallback file, log, alert, hang up     |
 *
 * The ladder is a state object rather than a pile of `if`s scattered through the session
 * because the levels have memory: level 2 is *two* errors, level 4 is a reconnect that
 * already happened, and level 6 is only reachable after 5. Scattered, those counters end
 * up in three different places and one of them gets reset by mistake.
 *
 * Level 6 plays a **static file**. If TTS is what broke, generating the apology with TTS
 * will also fail — so `fallback.pcm` is on disk, generated at build time, and the only
 * thing level 6 needs is a file handle and a socket.
 */

export type LadderLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6

export const FILLER_LINE = 'One moment, let me check that.'
export const CALLBACK_LINE =
  "I'm having trouble with our booking system. Let me take your number and have the team call you back."
export const TRANSFER_LINE = "I'm having a technical issue. Connecting you to the team."
export const VOICEMAIL_LINE = "I can't reach the team right now, so I'll take a message instead."
export const HOLD_LINE = 'Bear with me one second.'

/** VOICE.md §7.1: "reconnect once, budget 2 s". */
export const RECONNECT_BUDGET_MS = 2_000
/** "replay the last 3 turns as context" — enough for continuity, bounded so a flapping
 *  connection cannot re-send a nine-minute context repeatedly. */
export const REPLAY_TURNS = 3

export interface LadderActions {
  /** Out-of-band speech. Never becomes a conversation turn. */
  say(text: string): Promise<void>
  /** Level 3: audio with no engine involved. */
  playHoldAudio(): Promise<void>
  /** Level 3: one attempt, within `RECONNECT_BUDGET_MS`. Resolves false on failure. */
  reconnectEngine(): Promise<boolean>
  /** Level 2. */
  captureLead(reason: string): Promise<boolean>
  /** Level 4. Resolves false when there is nobody to transfer to. */
  transfer(reason: string): Promise<boolean>
  /** Level 5. Resolves false when voicemail is not available either. */
  voicemail(reason: string): Promise<boolean>
  /** Level 6. The static file, then hang up. */
  playFallbackAndHangUp(reason: string): Promise<void>
  /** Level 6 also alerts the owner. */
  alert(reason: string, detail: Record<string, unknown>): void
}

export interface LadderOutcome {
  readonly level: LadderLevel
  readonly action:
    | 'filler'
    | 'retry'
    | 'lead'
    | 'reconnected'
    | 'transferred'
    | 'voicemail'
    | 'fallback'
  readonly callEnded: boolean
}

export class FailureLadder {
  private toolErrors = 0
  /** The intent the current run of tool errors belongs to. A new intent resets the count. */
  private erroringIntent: string | null = null
  private reconnectsUsed = 0
  private highest: LadderLevel = 0

  constructor(private readonly actions: LadderActions) {}

  get highestLevel(): LadderLevel {
    return this.highest
  }

  get consecutiveToolErrors(): number {
    return this.toolErrors
  }

  /** A tool succeeded. The run of failures for that intent is over. */
  noteToolSuccess(): void {
    this.toolErrors = 0
    this.erroringIntent = null
  }

  /** Level 0: a tool has been running longer than the budget. */
  async speakFiller(): Promise<LadderOutcome> {
    this.raise(0)
    await this.actions.say(FILLER_LINE)
    return { level: 0, action: 'filler', callEnded: false }
  }

  /**
   * Levels 1 and 2, driven by how many times this intent has already failed.
   *
   * The retry at level 1 is *silent*. Narrating a retry ("let me try that again") teaches
   * the caller that the system is unreliable at the exact moment it is about to succeed.
   */
  async noteToolError(intent: string): Promise<LadderOutcome> {
    if (this.erroringIntent !== intent) {
      this.erroringIntent = intent
      this.toolErrors = 0
    }
    this.toolErrors += 1

    if (this.toolErrors === 1) {
      this.raise(1)
      return { level: 1, action: 'retry', callEnded: false }
    }

    this.raise(2)
    await this.actions.say(CALLBACK_LINE)
    const captured = await this.actions.captureLead(`tool_failure:${intent}`)
    if (captured) return { level: 2, action: 'lead', callEnded: false }
    return this.escalate(`lead_capture_failed:${intent}`)
  }

  /**
   * Level 3: the speech engine dropped.
   *
   * Hold audio *first*, before the reconnect is attempted, because the reconnect takes up
   * to two seconds and two seconds of silence on a phone line is when people hang up.
   */
  async engineDropped(reason: string): Promise<LadderOutcome> {
    this.raise(3)
    if (this.reconnectsUsed >= 1) {
      // Second drop. VOICE.md §7.1 does not offer a third attempt, and a flapping
      // connection would burn the caller's patience faster than it would recover.
      return this.escalate(`engine_dropped_twice:${reason}`)
    }
    this.reconnectsUsed += 1

    await this.actions.playHoldAudio()
    const recovered = await this.actions.reconnectEngine()
    if (recovered) return { level: 3, action: 'reconnected', callEnded: false }
    return this.escalate(`engine_reconnect_failed:${reason}`)
  }

  /** Levels 4 → 5 → 6, in order, stopping at the first that works. */
  async escalate(reason: string): Promise<LadderOutcome> {
    this.raise(4)
    await this.actions.say(TRANSFER_LINE)
    if (await this.actions.transfer(reason)) {
      return { level: 4, action: 'transferred', callEnded: true }
    }

    this.raise(5)
    await this.actions.say(VOICEMAIL_LINE)
    if (await this.actions.voicemail(reason)) {
      return { level: 5, action: 'voicemail', callEnded: true }
    }

    return this.totalFailure(reason)
  }

  /** Level 6. The static file, because TTS may be what broke. */
  async totalFailure(reason: string): Promise<LadderOutcome> {
    this.raise(6)
    this.actions.alert('call_failure', { reason, level: 6 })
    await this.actions.playFallbackAndHangUp(reason)
    return { level: 6, action: 'fallback', callEnded: true }
  }

  private raise(level: LadderLevel): void {
    if (level > this.highest) this.highest = level
  }
}
