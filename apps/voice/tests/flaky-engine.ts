/**
 * A speech engine whose connection can be pulled out from under a live call.
 *
 * "Kill the OpenAI connection mid-call: it reconnects and continues. Kill it twice: it
 * transfers." Killing a real socket in a test would test the socket; what the phase brief
 * is asking about is the *session's* reaction, so this drops the connection the only way
 * `CallSession` can ever learn about it — an `onError` with `connection_lost`.
 *
 * Everything else is a real `MockSpeechEngine`, so the call before and after a drop is a
 * real conversation with real tool calls.
 */

import { MockSpeechEngine } from '@nova/providers/speech'
import type { AudioFrame } from '@nova/providers/audio'
import type {
  AgentSession,
  EngineError,
  EngineHandle,
  EngineToolCall,
  EngineToolResult,
  EngineTurn,
  EngineUsage,
  SpeechEngine,
  TranscriptDelta,
} from '@nova/providers/speech'

class DroppableHandle implements EngineHandle {
  private errorCb: ((error: EngineError) => void) | null = null
  private dropped = false

  constructor(private readonly inner: EngineHandle) {}

  /** Pull the connection. Exactly what a closed WebSocket looks like from up here. */
  drop(): void {
    if (this.dropped) return
    this.dropped = true
    this.errorCb?.({ code: 'connection_lost', message: 'socket closed', fatal: false })
  }

  greet(): void {
    if (!this.dropped) this.inner.greet()
  }
  pushAudio(frame: AudioFrame): void {
    if (!this.dropped) this.inner.pushAudio(frame)
  }
  pushText(text: string): void {
    if (!this.dropped) this.inner.pushText(text)
  }
  onAudioOut(cb: (frame: AudioFrame) => void): void {
    this.inner.onAudioOut(cb)
  }
  onTranscript(cb: (delta: TranscriptDelta) => void): void {
    this.inner.onTranscript(cb)
  }
  onToolCall(cb: (call: EngineToolCall) => Promise<EngineToolResult>): void {
    this.inner.onToolCall(cb)
  }
  onUsage(cb: (usage: EngineUsage) => void): void {
    this.inner.onUsage(cb)
  }
  onSpeechStarted(cb: () => void): void {
    this.inner.onSpeechStarted(cb)
  }
  onSpeechStopped(cb: () => void): void {
    this.inner.onSpeechStopped(cb)
  }
  onTurnEnd(cb: () => void): void {
    this.inner.onTurnEnd(cb)
  }
  onError(cb: (error: EngineError) => void): void {
    this.errorCb = cb
    this.inner.onError(cb)
  }
  interrupt(playedMs: number): void {
    if (!this.dropped) this.inner.interrupt(playedMs)
  }
  async say(text: string): Promise<void> {
    if (!this.dropped) await this.inner.say(text)
  }
  history(): readonly EngineTurn[] {
    return this.inner.history()
  }
  async close(): Promise<void> {
    this.dropped = true
    await this.inner.close()
  }
}

export class FlakyEngine implements SpeechEngine {
  readonly name = 'mock' as const

  private readonly inner = new MockSpeechEngine()
  private readonly handles: DroppableHandle[] = []
  /** Start attempts from this one on reject — a reconnect into a dead upstream. */
  private failFromAttempt = Number.POSITIVE_INFINITY

  get starts(): number {
    return this.handles.length + this.refusedStarts
  }

  private refusedStarts = 0

  async start(session: AgentSession): Promise<EngineHandle> {
    if (this.starts + 1 >= this.failFromAttempt) {
      this.refusedStarts += 1
      throw new Error('engine unavailable')
    }
    const handle = new DroppableHandle(await this.inner.start(session))
    this.handles.push(handle)
    return handle
  }

  /** Kill whatever connection the call is on now. */
  dropCurrent(): void {
    this.handles.at(-1)?.drop()
  }

  refuseFrom(attempt: number): void {
    this.failFromAttempt = attempt
  }
}
