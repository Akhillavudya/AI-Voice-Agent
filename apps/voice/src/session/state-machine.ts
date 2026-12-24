/**
 * Two state machines, and they are deliberately separate.
 *
 * **The call machine** (MASTER-PLAN 3.3) is persisted. It answers "what is happening on
 * this call" for the dashboard, the watchdog, and every analytics number the owner will
 * ever look at. It moves on the order of seconds.
 *
 * **The media machine** (VOICE.md §5.4) is in memory. It answers "who is talking right
 * now" and moves on the order of tens of milliseconds. `INTERRUPTED` exists in it so that
 * audio still arriving from the engine — which takes a moment to notice it was cut off —
 * is *discarded rather than queued*. Without that state, the tail of the interrupted
 * sentence plays after the caller finishes interrupting, which is the barge-in bug that
 * looks like the fix did not work.
 *
 * Persisting the media states would write four rows a second per call and tell nobody
 * anything. Running barge-in off the persisted state would make every interruption a
 * database round trip.
 */

import { canTransition, type CallState } from '@nova/core'

export type MediaState = 'IDLE' | 'SPEAKING' | 'INTERRUPTED' | 'LISTENING'

const MEDIA_TRANSITIONS: Readonly<Record<MediaState, readonly MediaState[]>> = {
  IDLE: ['SPEAKING', 'LISTENING'],
  SPEAKING: ['IDLE', 'INTERRUPTED'],
  // Not back to SPEAKING: the engine has to acknowledge the truncation first, which it
  // does by producing a *new* response. Anything from the old one is discarded.
  INTERRUPTED: ['LISTENING', 'IDLE'],
  LISTENING: ['SPEAKING', 'IDLE'],
}

export class MediaStateMachine {
  private current: MediaState = 'IDLE'

  get state(): MediaState {
    return this.current
  }

  /** True while outbound audio must be thrown away rather than queued. */
  get discardingOutbound(): boolean {
    return this.current === 'INTERRUPTED'
  }

  get isSpeaking(): boolean {
    return this.current === 'SPEAKING'
  }

  can(to: MediaState): boolean {
    return this.current === to || (MEDIA_TRANSITIONS[this.current] ?? []).includes(to)
  }

  /** Returns false for an illegal move rather than throwing: the media path must not
   *  drop a call over a state bookkeeping mistake. The caller logs it. */
  to(next: MediaState): boolean {
    if (this.current === next) return true
    if (!this.can(next)) return false
    this.current = next
    return true
  }

  reset(): void {
    this.current = 'IDLE'
  }
}

/**
 * The persisted call state, mirrored in memory so the session does not read the row back
 * on every transition.
 *
 * `canTransition` is core's — one definition of the legal moves, shared with the watchdog
 * and with anything else that ever writes `calls.state`.
 */
export class CallStateTracker {
  constructor(private current: CallState = 'ringing') {}

  get state(): CallState {
    return this.current
  }

  /** The next state, or null when the move is not legal. Never throws. */
  plan(next: CallState): CallState | null {
    if (this.current === next) return null
    return canTransition(this.current, next) ? next : null
  }

  commit(next: CallState): void {
    this.current = next
  }
}
