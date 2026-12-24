/**
 * A browser, without a browser.
 *
 * `DevCaller` does exactly what `public/dev-call.js` does — the same frames in the same
 * order, the same mark echoes, the same `/dev/answer` and `/dev/say` calls — so the
 * end-to-end test exercises the path a human exercises by clicking Call, and a change
 * that breaks the page breaks the suite.
 */

import { WebSocket } from 'ws'
import { bytesFromPcm16, encodeBase64, pcm16FromBytes, decodeBase64 } from '@nova/providers/audio'

const SAMPLE_RATE = 16000
const FRAME_MS = 20
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000
/** How often the open mic flushes. Five 20 ms frames a tick, as a real stream does. */
const MIC_TICK_MS = 100

export interface AnswerResult {
  readonly kind: 'connect' | 'divert'
  readonly callId: string
  readonly businessId?: string
  readonly wsUrl?: string
  readonly token?: string
  readonly providerCallSid?: string
  readonly reason?: string
}

export interface ObservedEvent {
  readonly kind: string
  readonly [key: string]: unknown
}

export class DevCaller {
  readonly received: unknown[] = []
  readonly observed: ObservedEvent[] = []
  /** Every media payload the server sent, decoded. The "what the caller heard" record. */
  readonly heard: Int16Array[] = []
  /** Wall-clock time of every `clear` frame the server sent. */
  readonly clears: number[] = []

  private ws: WebSocket | null = null
  private observer: WebSocket | null = null
  private streamSid = ''
  private answer: AnswerResult | null = null
  private startedAt = 0
  /** Marks are echoed once "played", which is how the server gets an exact playedMs. */
  private queuedSamples = 0
  private playedSamples = 0
  private pendingMarks: { name: string; at: number }[] = []
  /** Media timestamps advance 20 ms a frame, as a real provider's do. */
  private mediaClockMs = 0
  private lastMediaAt = 0
  private micTimer: ReturnType<typeof setInterval> | null = null
  private energyFrames = 0
  private energyRms = 0
  /** When the current burst of caller speech first hit the wire. */
  private energyStartedAt = 0
  /** When the server said it had *detected* the barge-in. */
  private bargeInDetectedAt = 0

  constructor(private readonly baseUrl: string) {}

  get callId(): string {
    return this.answer?.callId ?? ''
  }

  get heardSamples(): number {
    let total = 0
    for (const chunk of this.heard) total += chunk.length
    return total
  }

  get heardMs(): number {
    return (this.heardSamples / SAMPLE_RATE) * 1000
  }

  /**
   * Milliseconds from the caller's speech reaching the wire to the server's `clear`.
   *
   * Measured from the first energy frame actually sent, not from the moment the test
   * asked for one: the mic flushes in 100 ms batches, and charging the server for the
   * harness's own buffering would measure the harness.
   */
  /**
   * Milliseconds from the server detecting the barge-in to its `clear` frame.
   *
   * This is the number VOICE.md §5 budgets 200 ms for: steps 1 and 2, both of which are
   * pure local work. Detection itself cannot happen sooner than the jitter buffer plus
   * the 120 ms of continuous speech §5.3 requires before triggering.
   */
  get clearAfterDetectionMs(): number | null {
    if (this.bargeInDetectedAt === 0) return null
    const clear = this.clears.find((at) => at >= this.bargeInDetectedAt)
    return clear === undefined ? null : clear - this.bargeInDetectedAt
  }

  get bargeInResponseMs(): number | null {
    if (this.energyStartedAt === 0) return null
    const clear = this.clears.find((at) => at >= this.energyStartedAt)
    return clear === undefined ? null : clear - this.energyStartedAt
  }

  async dial(from: string, to: string): Promise<AnswerResult> {
    const response = await fetch(`${this.baseUrl}/dev/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from, to }),
    })
    const body = (await response.json()) as { data?: AnswerResult; error?: { message: string } }
    if (body.data === undefined) throw new Error(body.error?.message ?? 'answer failed')
    this.answer = body.data
    return body.data
  }

  /** Opens both sockets and sends `connected` + `start`, exactly as the page does. */
  async connect(from: string, to: string): Promise<void> {
    const answer = this.answer
    if (answer === null || answer.wsUrl === undefined) throw new Error('dial first')

    this.observer = new WebSocket(
      `${this.baseUrl.replace('http', 'ws')}/dev/observe?callId=${answer.callId}`,
    )
    this.observer.on('message', (data: unknown) => {
      const event = JSON.parse(String(data)) as ObservedEvent
      if (event.kind === 'barge_in' && this.bargeInDetectedAt === 0) {
        this.bargeInDetectedAt = Date.now()
      }
      this.observed.push(event)
    })
    await once(this.observer, 'open')

    const ws = new WebSocket(answer.wsUrl)
    this.ws = ws
    ws.on('message', (data: unknown) => this.handleFrame(String(data)))
    await once(ws, 'open')
    this.startedAt = Date.now()

    this.send({ event: 'connected', protocol: 'Call', version: '1.0.0' })
    this.streamSid = `dev-${answer.providerCallSid ?? answer.callId}`
    this.send({
      event: 'start',
      stream_sid: this.streamSid,
      start: {
        stream_sid: this.streamSid,
        call_sid: answer.providerCallSid ?? answer.callId,
        from,
        to,
        custom_parameters: { token: answer.token ?? '' },
        media_format: { encoding: 'audio/x-l16', sample_rate: SAMPLE_RATE },
      },
    })

    this.micTimer = setInterval(() => this.pumpMic(), MIC_TICK_MS)
    this.micTimer.unref?.()
  }

  private handleFrame(raw: string): void {
    const frame = JSON.parse(raw) as {
      event: string
      media?: { payload: string }
      mark?: { name: string }
    }
    this.received.push(frame)

    if (frame.event === 'media' && frame.media !== undefined) {
      const samples = pcm16FromBytes(decodeBase64(frame.media.payload))
      this.heard.push(samples)
      this.queuedSamples += samples.length
      this.lastMediaAt = Date.now()
      return
    }
    if (frame.event === 'mark' && frame.mark !== undefined) {
      this.pendingMarks.push({ name: frame.mark.name, at: this.queuedSamples })
      return
    }
    if (frame.event === 'clear') {
      // Barge-in step 2 arriving. Everything not yet "played" is dropped, which is what
      // makes the audio actually stop.
      this.clears.push(Date.now())
      this.queuedSamples = this.playedSamples
      this.pendingMarks.length = 0
    }
  }

  /**
   * Advances playback by `ms` and echoes any marks that have now drained.
   *
   * The test drives this rather than a real audio clock so a five-second utterance does
   * not take five seconds to assert on.
   */
  playOut(ms: number): void {
    this.playedSamples = Math.min(
      this.queuedSamples,
      this.playedSamples + Math.round((SAMPLE_RATE * ms) / 1000),
    )
    while (this.pendingMarks.length > 0 && (this.pendingMarks[0]?.at ?? 0) <= this.playedSamples) {
      const mark = this.pendingMarks.shift()
      if (mark !== undefined) {
        this.send({ event: 'mark', stream_sid: this.streamSid, mark: { name: mark.name } })
      }
    }
  }

  /**
   * Queues `frames` of caller audio at the given RMS into the outgoing stream.
   *
   * The mic runs continuously — see `pumpMic` — so this only decides what the next few
   * frames contain. Nothing is sent from here.
   */
  sendAudio(rms: number, frames = 1): void {
    this.energyRms = rms
    this.energyFrames += frames
  }

  /**
   * The open mic, exactly as a phone line behaves: 50 frames a second, forever, silence
   * included.
   *
   * Two things depend on it and both are silent failures otherwise. The jitter buffer
   * drains when a frame arrives and at no other time, so a lone burst with nothing behind
   * it sits in the buffer until the call ends. And the VAD needs consecutive frames above
   * threshold to declare speech — a burst that arrives as one slot is 20 ms of energy, not
   * 240, and never fires.
   */
  private pumpMic(): void {
    const batch = Math.round(MIC_TICK_MS / FRAME_MS)
    for (let f = 0; f < batch; f += 1) {
      const rms = this.energyFrames > 0 ? this.energyRms : 0
      if (this.energyFrames > 0) this.energyFrames -= 1
      this.sendFrame(rms)
    }
  }

  private sendFrame(rms: number): void {
    const pcm = new Int16Array(FRAME_SAMPLES)
    if (rms > 0) {
      if (this.energyStartedAt === 0) this.energyStartedAt = Date.now()
      const amplitude = rms * Math.SQRT2 * 32767
      for (let i = 0; i < FRAME_SAMPLES; i += 1) {
        pcm[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE))
      }
    }
    this.send({
      event: 'media',
      stream_sid: this.streamSid,
      media: {
        chunk: this.mediaClockMs / FRAME_MS + 1,
        // Consecutive frames are 20 ms apart on the wire. Stamping them all with one
        // wall-clock reading collapses them into a single jitter-buffer slot.
        timestamp: String(this.mediaClockMs),
        payload: encodeBase64(bytesFromPcm16(pcm)),
      },
    })
    this.mediaClockMs += FRAME_MS
  }

  /**
   * Waits until the agent has stopped sending audio, echoing marks as it goes.
   *
   * A real caller waits for the receptionist to finish. A test that does not is issuing a
   * barge-in on every turn, and a barge-in truncates the agent's turn to what was heard —
   * which after 200 ms is nothing at all, taking the conversation's state with it.
   */
  async waitUntilQuiet({ quietMs = 350, timeoutMs = 30_000 } = {}): Promise<void> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      this.playOut(1_000)
      if (this.lastMediaAt > 0 && Date.now() - this.lastMediaAt >= quietMs) return
      if (Date.now() > deadline) throw new Error('timed out waiting for the agent to stop speaking')
      await sleep(50)
    }
  }

  /** The caller's words, over HTTP, exactly as the page sends them. */
  async say(text: string): Promise<void> {
    await fetch(`${this.baseUrl}/dev/say`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ callId: this.callId, text }),
    })
  }

  press(digit: string): void {
    this.send({ event: 'dtmf', stream_sid: this.streamSid, dtmf: { digit } })
  }

  hangUp(): void {
    this.send({ event: 'stop', stream_sid: this.streamSid, stop: { reason: 'caller_hung_up' } })
  }

  async close(): Promise<void> {
    if (this.micTimer !== null) {
      clearInterval(this.micTimer)
      this.micTimer = null
    }
    this.ws?.close()
    this.observer?.close()
    await sleep(50)
  }

  transcript(role?: string): { role: string; text: string; turnId: string; latencyMs: number | null }[] {
    return this.observed
      .filter(
        (event): event is ObservedEvent & { role: string; text: string; turnId: string; latencyMs: number | null } =>
          event.kind === 'transcript' && (role === undefined || event['role'] === role),
      )
      .map((event) => ({
        role: event.role,
        text: event.text,
        turnId: event.turnId,
        latencyMs: event.latencyMs,
      }))
  }

  /** Latest text per turn, which is what a corrected barge-in turn ends up as. */
  finalTranscript(role?: string): { role: string; text: string }[] {
    const byTurn = new Map<string, { role: string; text: string }>()
    for (const entry of this.transcript(role)) byTurn.set(entry.turnId, entry)
    return [...byTurn.values()]
  }

  toolCalls(): string[] {
    return this.observed
      .filter((event) => event.kind === 'tool')
      .map((event) => String(event['name']))
  }

  ladderEvents(): { level: number; action: string }[] {
    return this.observed
      .filter((event) => event.kind === 'ladder')
      .map((event) => ({ level: Number(event['level']), action: String(event['action']) }))
  }

  private send(frame: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame))
  }
}

export function once(socket: WebSocket, event: 'open' | 'close'): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once(event, () => resolve())
    socket.once('error', reject)
  })
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Polls until `check` is true or the budget runs out. Nicer failures than a bare sleep. */
export async function waitFor(
  check: () => boolean | Promise<boolean>,
  { timeoutMs = 5_000, everyMs = 25, label = 'condition' } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(everyMs)
  }
}
