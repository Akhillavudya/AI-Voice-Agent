/**
 * The media path, both directions, with the barge-in sequence in one place.
 *
 * ```
 *  inbound   wire -> decode -> jitter buffer (80 ms) -> resample up -> engine
 *  outbound  engine -> resample down -> framer (whole chunks) -> pacer (100 ms) -> wire
 * ```
 *
 * Barge-in is the reason this is a class and not three functions. VOICE.md §5 lists three
 * steps, and doing one or two of them is the most common voice-agent bug in existence:
 *
 *   1. **Stop sending.** Cancel the pacing timer, discard the outbound buffer. ~0 ms.
 *   2. **Flush the provider.** Send `clear`. The provider has already buffered audio you
 *      sent — stopping your own sends does not stop the caller hearing it, and 200-600 ms
 *      of speech is typically in flight.
 *   3. **Truncate the engine.** `engine.interrupt(playedMs)`. The model believes it said
 *      the whole sentence.
 *
 * Step 3 is the one people skip, and skipping it is why an agent later says "as I
 * mentioned, four o'clock" about a sentence the caller never heard the end of.
 */

import {
  JitterBuffer,
  OutboundFramer,
  OutboundPacer,
  Resampler,
  pcm16FromBytes,
  type AudioFrame,
  type JitterStats,
  type SampleRate,
} from '@nova/providers/audio'
import {
  outboundChunkBytes,
  silenceByteFor,
  type MediaSessionRef,
  type TelephonyProvider,
} from '@nova/providers/telephony'
import { MediaStateMachine } from '../session/state-machine'

export interface PipelineOptions {
  readonly provider: TelephonyProvider
  readonly session: MediaSessionRef
  readonly engineSampleRate: SampleRate
  /** Writes one text frame to the WebSocket. */
  readonly send: (payload: string) => void
  /** The first outbound audio byte of a turn just hit the socket. Stops the latency clock. */
  readonly onFirstByte: () => void
  /** Outbound audio finished playing. Drives SPEAKING -> IDLE. */
  readonly onDrained: () => void
  readonly jitterMs?: number
  readonly leadMs?: number
  readonly now?: () => number
}

export class MediaPipeline {
  readonly state = new MediaStateMachine()

  private readonly options: PipelineOptions
  private readonly now: () => number
  private readonly upstream: Resampler
  private readonly downstream: Resampler
  private readonly jitter: JitterBuffer
  private readonly framer: OutboundFramer
  private readonly pacer: OutboundPacer
  private readonly startedAt: number
  /** Set once per utterance, cleared when it drains. Drives `onFirstByte`. */
  private awaitingFirstByte = false
  private closed = false

  constructor(options: PipelineOptions) {
    this.options = options
    this.now = options.now ?? ((): number => Date.now())
    this.startedAt = this.now()

    const spec = options.provider.audioSpec
    this.upstream = new Resampler({ from: spec.sampleRate, to: options.engineSampleRate })
    this.downstream = new Resampler({ from: options.engineSampleRate, to: spec.sampleRate })
    this.jitter = new JitterBuffer({
      sampleRate: spec.sampleRate,
      frameMs: spec.frameMs,
      ...(options.jitterMs === undefined ? {} : { targetMs: options.jitterMs }),
    })
    this.framer = new OutboundFramer({
      chunkBytes: outboundChunkBytes(spec),
      alignBytes: spec.frameBytes,
      silenceByte: silenceByteFor(spec),
    })
    this.pacer = new OutboundPacer({
      chunkMs: spec.outboundChunkMs,
      ...(options.leadMs === undefined ? {} : { leadMs: options.leadMs }),
      useMarks: options.provider.echoesMarks,
      now: this.now,
      send: (chunk, markName) => this.writeChunk(chunk, markName),
      onDrained: () => this.handleDrained(),
    })
  }

  get elapsedMs(): number {
    return this.now() - this.startedAt
  }

  get jitterStats(): JitterStats {
    return this.jitter.stats
  }

  /** Milliseconds of the current utterance the caller has actually heard. */
  playedMs(): number {
    return this.pacer.playedMs()
  }

  /* ------------------------------------------------------------- inbound */

  /**
   * Wire audio in; engine-rate frames out, in timeline order with gaps as silence.
   *
   * The jitter buffer is drained here rather than on a timer because a frame arriving is
   * the only event that can make another frame releasable, and a 20 ms timer next to a
   * 20 ms packet stream just adds a phase offset to every turn.
   */
  pushInbound(frame: AudioFrame): AudioFrame[] {
    if (this.closed) return []
    this.jitter.push(frame)
    const released = this.jitter.drain(this.elapsedMs)
    return released.map((slot) => ({
      pcm: this.upstream.process(slot.pcm),
      sampleRate: this.options.engineSampleRate,
      timestampMs: slot.timestampMs,
    }))
  }

  /* ------------------------------------------------------------ outbound */

  /**
   * Engine audio out.
   *
   * Discarded outright while `INTERRUPTED`: the engine takes a moment to notice it was
   * cut off, and queueing what it produces in the meantime is what makes the tail of an
   * interrupted sentence play after the caller has finished interrupting.
   */
  pushOutbound(frame: AudioFrame): void {
    if (this.closed) return
    if (this.state.discardingOutbound) return

    if (!this.state.isSpeaking) {
      this.state.to('SPEAKING')
      this.awaitingFirstByte = true
    }
    const atWire = this.downstream.process(frame.pcm)
    const encoded = this.options.provider.encodeSamples(atWire)
    this.pacer.enqueue(this.framer.pushBytes(encoded))
  }

  /**
   * End of turn: emit the remainder, padded to the frame boundary.
   *
   * The one place padding is correct, because the silence lands after the speech rather
   * than inside a word (VOICE.md §4.1).
   */
  flushOutbound(): void {
    if (this.closed || this.state.discardingOutbound) return
    const tail = this.framer.flush()
    if (tail !== null) this.pacer.enqueue([tail])
  }

  /** Bypasses the engine entirely: hold audio, the level-6 fallback file. */
  playRaw(pcm: Int16Array, sampleRate: SampleRate): void {
    if (this.closed) return
    const resampler =
      sampleRate === this.options.provider.audioSpec.sampleRate
        ? null
        : new Resampler({ from: sampleRate, to: this.options.provider.audioSpec.sampleRate })
    const atWire = resampler === null ? pcm : resampler.process(pcm)
    const encoded = this.options.provider.encodeSamples(atWire)
    if (!this.state.isSpeaking) {
      this.state.to('SPEAKING')
      this.awaitingFirstByte = true
    }
    this.pacer.enqueue(this.framer.pushBytes(encoded))
    const tail = this.framer.flush()
    if (tail !== null) this.pacer.enqueue([tail])
  }

  /* ------------------------------------------------------------ barge-in */

  /**
   * Steps 1 and 2. Returns `playedMs` for step 3, which the caller passes to the engine.
   *
   * Read `playedMs` *before* clearing the pacer: clearing resets the utterance clock, and
   * reading after would tell the engine the caller heard nothing, which truncates the
   * whole turn away.
   */
  bargeIn(): number {
    const playedMs = this.pacer.playedMs()
    this.state.to('INTERRUPTED')

    // 1. Stop sending.
    this.pacer.clear()
    this.framer.clear()

    // 2. Flush what the provider already has. Without this the caller keeps hearing the
    //    agent for another 200-600 ms after they interrupted.
    const clear = this.options.provider.buildClearFrame(this.options.session)
    if (clear !== null) this.options.send(clear)

    this.awaitingFirstByte = false
    return playedMs
  }

  /** The engine has produced something new; it is safe to speak again. */
  resumeAfterInterrupt(): void {
    if (this.state.state === 'INTERRUPTED') this.state.to('LISTENING')
  }

  acknowledgeMark(name: string): void {
    this.pacer.acknowledgeMark(name)
  }

  /* --------------------------------------------------------------- close */

  close(): void {
    this.closed = true
    this.pacer.stop()
    this.framer.clear()
    this.jitter.clear()
  }

  /* -------------------------------------------------------------- internals */

  private writeChunk(chunk: Uint8Array, markName: string | null): void {
    const payload = this.options.provider.encodeOutboundAudio(chunk, this.options.session)
    if (payload === null) return
    this.options.send(payload)

    // The turn clock stops at the first byte *written to the socket*, not at the first
    // byte the engine produced: the resampler, the framer and the pacer are all inside
    // the budget (VOICE.md §6.1).
    if (this.awaitingFirstByte) {
      this.awaitingFirstByte = false
      this.options.onFirstByte()
    }

    if (markName !== null) {
      const mark = this.options.provider.buildMarkFrame(this.options.session, markName)
      if (mark !== null) this.options.send(mark)
    }
  }

  private handleDrained(): void {
    this.state.to('IDLE')
    this.options.onDrained()
  }
}

/** Decode helper for the raw fallback file, which is stored as 8 kHz PCM16. */
export function pcmFromFile(bytes: Uint8Array): Int16Array {
  return pcm16FromBytes(bytes)
}
