/**
 * Two AudioWorklet processors: the microphone tap and the playback queue.
 *
 * They live in a worklet rather than in a ScriptProcessorNode because the audio thread is
 * the only place you can produce frames on an exact 20 ms grid. A main-thread timer drifts
 * under load, and drift on the capture side is indistinguishable from network jitter — it
 * would make the jitter buffer look broken when the browser is the thing at fault.
 */

/** Capture: Float32 in at the context rate, Int16 20 ms frames out to the main thread. */
class MicCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const frameMs = options?.processorOptions?.frameMs ?? 20
    this.frameSamples = Math.round((sampleRate * frameMs) / 1000)
    this.buffer = new Int16Array(this.frameSamples)
    this.filled = 0
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (channel === undefined) return true

    for (let i = 0; i < channel.length; i += 1) {
      // Clamp once, on the way to Int16. Letting the assignment wrap turns a loud
      // syllable into a full-scale sign flip, which is a click, not distortion.
      const sample = Math.max(-1, Math.min(1, channel[i]))
      this.buffer[this.filled] = Math.round(sample * 32767)
      this.filled += 1

      if (this.filled === this.frameSamples) {
        const frame = this.buffer.slice()
        this.port.postMessage(frame, [frame.buffer])
        this.filled = 0
      }
    }
    return true
  }
}

/**
 * Playback: a sample queue the main thread appends to and can flush.
 *
 * The flush is what makes barge-in audible on this page. The provider's `clear` event
 * means "drop everything you have queued", and a player that ignored it would keep
 * playing the interrupted sentence — which is exactly the bug the page exists to catch.
 */
class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super()
    this.queue = []
    this.offset = 0
    this.playedSamples = 0
    this.reportedAt = 0

    this.port.onmessage = (event) => {
      const message = event.data
      if (message.type === 'push') {
        this.queue.push(message.samples)
        return
      }
      if (message.type === 'clear') {
        this.queue.length = 0
        this.offset = 0
      }
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0]?.[0]
    if (output === undefined) return true

    for (let i = 0; i < output.length; i += 1) {
      const head = this.queue[0]
      if (head === undefined) {
        output[i] = 0
        continue
      }
      output[i] = head[this.offset] / 32768
      this.offset += 1
      this.playedSamples += 1
      if (this.offset >= head.length) {
        this.queue.shift()
        this.offset = 0
      }
    }

    // Report playback position about every 20 ms. The main thread turns it into mark
    // acknowledgements, which is what gives the server an exact `playedMs`.
    if (this.playedSamples - this.reportedAt >= sampleRate / 50) {
      this.reportedAt = this.playedSamples
      this.port.postMessage({ played: this.playedSamples, queued: this.queue.length })
    }
    return true
  }
}

registerProcessor('mic-capture', MicCapture)
registerProcessor('pcm-player', PcmPlayer)
