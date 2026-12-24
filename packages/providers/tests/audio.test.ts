/**
 * The media primitives, tested where they actually break.
 *
 * Every case here is a bug VOICE.md names: aliasing from naive decimation, a click at a
 * frame boundary from resetting filter state, a ragged frame, a zero-padded remainder in
 * the middle of a word, a jitter buffer that repeats the last frame instead of admitting
 * a gap, and a pacer that dumps a whole response into the socket leaving barge-in
 * nothing to cancel.
 */

import { describe, expect, it } from 'vitest'
import {
  JitterBuffer,
  OutboundFramer,
  OutboundPacer,
  Resampler,
  bytesFromPcm16,
  decodeBase64,
  encodeBase64,
  mulawDecode,
  mulawEncode,
  pcm16FromBytes,
  rmsLevel,
  spokenDurationMs,
  synthesizeSpeech,
  type TimerHandle,
} from '../src/audio/index'

/* ---------------------------------------------------------------------- pcm */

function sine(sampleRate: number, hz: number, samples: number, amplitude = 0.5): Int16Array {
  const out = new Int16Array(samples)
  for (let i = 0; i < samples; i += 1) {
    out[i] = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * hz * i) / sampleRate))
  }
  return out
}

/** Energy of `pcm` in a narrow band around `hz`, by direct correlation. */
function bandEnergy(pcm: Int16Array, sampleRate: number, hz: number): number {
  let real = 0
  let imaginary = 0
  for (let i = 0; i < pcm.length; i += 1) {
    const angle = (2 * Math.PI * hz * i) / sampleRate
    real += (pcm[i] ?? 0) * Math.cos(angle)
    imaginary += (pcm[i] ?? 0) * Math.sin(angle)
  }
  return Math.sqrt(real * real + imaginary * imaginary) / pcm.length
}

describe('pcm conversion', () => {
  it('round-trips through bytes and base64', () => {
    const original = sine(8000, 440, 320)
    const roundTripped = pcm16FromBytes(decodeBase64(encodeBase64(bytesFromPcm16(original))))
    expect([...roundTripped]).toEqual([...original])
  })

  it('decodes a misaligned byte offset', () => {
    // A Buffer sliced out of a larger one is not guaranteed to start on an even offset,
    // and `new Int16Array(buffer)` throws on that. The DataView path must not.
    const backing = new Uint8Array(9)
    backing.set([0, 0x34, 0x12, 0xff, 0xff], 0)
    const misaligned = backing.subarray(1, 5)
    expect(misaligned.byteOffset % 2).toBe(1)
    expect([...pcm16FromBytes(misaligned)]).toEqual([0x1234, -1])
  })
})

describe('mu-law', () => {
  it('encodes silence as 0xFF, not 0x00', () => {
    expect(mulawEncode(new Int16Array([0]))[0]).toBe(0xff)
  })

  it('round-trips within one companding step', () => {
    const original = sine(8000, 300, 400, 0.6)
    const decoded = mulawDecode(mulawEncode(original))
    for (let i = 0; i < original.length; i += 1) {
      const error = Math.abs((decoded[i] ?? 0) - (original[i] ?? 0))
      // mu-law is ~8 % relative at full scale by construction.
      expect(error).toBeLessThanOrEqual(Math.abs(original[i] ?? 0) * 0.09 + 8)
    }
  })
})

/* --------------------------------------------------------------- resampling */

describe('Resampler', () => {
  it('uses an integer 3:1 ratio for 8k <-> 24k', () => {
    const up = new Resampler({ from: 8000, to: 24000 })
    expect([up.l, up.m]).toEqual([3, 1])
    const down = new Resampler({ from: 24000, to: 8000 })
    expect([down.l, down.m]).toEqual([1, 3])
    // "96 taps at 24 kHz" — VOICE.md 3.3.
    expect(up.taps).toBe(96)
    expect(down.taps).toBe(96)
    expect(up.groupDelayMs).toBeCloseTo(1.98, 1)
  })

  it('produces exactly 3x the samples upsampling and 1/3 downsampling', () => {
    const up = new Resampler({ from: 8000, to: 24000 })
    expect(up.process(new Int16Array(160)).length).toBe(480)
    expect(up.process(new Int16Array(160)).length).toBe(480)

    const down = new Resampler({ from: 24000, to: 8000 })
    expect(down.process(new Int16Array(480)).length).toBe(160)
    expect(down.process(new Int16Array(480)).length).toBe(160)
  })

  it('preserves level rather than attenuating by the interpolation factor', () => {
    // Zero-stuffing divides energy by L. Without the compensating gain the agent is
    // 9.5 dB quiet and everyone blames the phone line.
    const up = new Resampler({ from: 8000, to: 24000 })
    const input = sine(8000, 500, 8000, 0.5)
    up.process(input.subarray(0, 800)) // let the delay line fill
    const output = up.process(input.subarray(800, 4800))
    expect(rmsLevel(output)).toBeGreaterThan(rmsLevel(input) * 0.9)
    expect(rmsLevel(output)).toBeLessThan(rmsLevel(input) * 1.1)
  })

  it('rejects out-of-band energy instead of aliasing it (the naive-decimation bug)', () => {
    // 5 kHz at 24 kHz is above the 4 kHz Nyquist of 8 kHz. Dropping every third sample
    // would fold it to 3 kHz, squarely in the speech band. The anti-alias filter must
    // remove it instead.
    const down = new Resampler({ from: 24000, to: 8000 })
    const input = sine(24000, 5000, 24000, 0.8)
    down.process(input.subarray(0, 2400))
    const output = down.process(input.subarray(2400, 24000))

    const folded = bandEnergy(output, 8000, 3000)
    const reference = bandEnergy(sine(8000, 3000, output.length, 0.8), 8000, 3000)
    expect(folded).toBeLessThan(reference * 0.02)
  })

  it('keeps filter state across frames so there is no click at the boundary', () => {
    // The single most common resampling bug: resetting the tap delay line every frame.
    // Processing in 20 ms frames must give the same samples as one long pass.
    const whole = new Resampler({ from: 8000, to: 24000 })
    const framed = new Resampler({ from: 8000, to: 24000 })
    const input = sine(8000, 700, 1600, 0.7)

    const wholeOut = whole.process(input)
    const parts: number[] = []
    for (let offset = 0; offset < input.length; offset += 160) {
      parts.push(...framed.process(input.subarray(offset, offset + 160)))
    }
    expect(parts.length).toBe(wholeOut.length)
    for (let i = 0; i < parts.length; i += 1) expect(parts[i]).toBe(wholeOut[i])
  })

  it('is an identity when the rates match', () => {
    const same = new Resampler({ from: 8000, to: 8000 })
    expect(same.isIdentity).toBe(true)
    const input = sine(8000, 400, 64)
    expect([...same.process(input)]).toEqual([...input])
  })

  it('survives a full round trip 8k -> 24k -> 8k with the signal intact', () => {
    const up = new Resampler({ from: 8000, to: 24000 })
    const down = new Resampler({ from: 24000, to: 8000 })
    const input = sine(8000, 800, 8000, 0.5)
    up.process(input.subarray(0, 800))
    const back = down.process(up.process(input.subarray(800)))
    const settled = back.subarray(200)
    expect(bandEnergy(settled, 8000, 800)).toBeGreaterThan(
      bandEnergy(sine(8000, 800, settled.length, 0.5), 8000, 800) * 0.85,
    )
  })
})

/* --------------------------------------------------------------- the framer */

describe('OutboundFramer', () => {
  it('emits only whole chunks and carries the remainder forward', () => {
    const framer = new OutboundFramer({ chunkBytes: 1600, alignBytes: 320 })
    expect(framer.pushBytes(new Uint8Array(1000))).toHaveLength(0)
    expect(framer.pendingBytes).toBe(1000)

    const chunks = framer.pushBytes(new Uint8Array(1000))
    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.byteLength).toBe(1600)
    // 400 bytes carried, not padded: padding here is 12.5 ms of silence inside a word.
    expect(framer.pendingBytes).toBe(400)
  })

  it('pads only on flush, and only up to the alignment boundary', () => {
    const framer = new OutboundFramer({ chunkBytes: 1600, alignBytes: 320 })
    framer.pushBytes(new Uint8Array(400).fill(7))
    const tail = framer.flush()
    expect(tail?.byteLength).toBe(640)
    expect(tail?.byteLength ?? 0 % 320).toBeTruthy()
    expect((tail?.byteLength ?? 1) % 320).toBe(0)
    expect(tail?.[399]).toBe(7)
    expect(tail?.[400]).toBe(0)
    expect(framer.flush()).toBeNull()
  })

  it('pads mu-law with 0xFF, because zero is full-scale noise there', () => {
    const framer = new OutboundFramer({ chunkBytes: 800, alignBytes: 160, silenceByte: 0xff })
    framer.pushBytes(new Uint8Array(10))
    expect(framer.flush()?.[159]).toBe(0xff)
  })

  it('drops everything on clear, which is barge-in step 1', () => {
    const framer = new OutboundFramer({ chunkBytes: 1600, alignBytes: 320 })
    framer.pushBytes(new Uint8Array(1500))
    framer.clear()
    expect(framer.pendingBytes).toBe(0)
    expect(framer.flush()).toBeNull()
  })

  it('refuses a chunk size that is not a multiple of the alignment', () => {
    expect(() => new OutboundFramer({ chunkBytes: 1000, alignBytes: 320 })).toThrow()
  })
})

/* -------------------------------------------------------- the jitter buffer */

describe('JitterBuffer', () => {
  it('holds frames for the target delay before releasing them', () => {
    const buffer = new JitterBuffer({ sampleRate: 8000, targetMs: 80, frameMs: 20 })
    buffer.push({ pcm: sine(8000, 300, 160), sampleRate: 8000, timestampMs: 0 })
    expect(buffer.drain(40)).toHaveLength(0)
    expect(buffer.drain(100)).toHaveLength(1)
  })

  it('reorders out-of-order arrivals by their own timestamp', () => {
    const buffer = new JitterBuffer({ sampleRate: 8000, targetMs: 80, frameMs: 20 })
    buffer.push({ pcm: new Int16Array(160).fill(2), sampleRate: 8000, timestampMs: 20 })
    buffer.push({ pcm: new Int16Array(160).fill(1), sampleRate: 8000, timestampMs: 0 })
    const drained = buffer.drain(200)
    expect(drained.map((frame) => frame.pcm[0])).toEqual([1, 2])
  })

  it('fills a genuine gap with silence rather than repeating the previous frame', () => {
    // Repeating is what makes the engine's endpointer think the caller is still talking.
    const buffer = new JitterBuffer({ sampleRate: 8000, targetMs: 80, frameMs: 20 })
    buffer.push({ pcm: new Int16Array(160).fill(9), sampleRate: 8000, timestampMs: 0 })
    buffer.push({ pcm: new Int16Array(160).fill(9), sampleRate: 8000, timestampMs: 40 })
    const drained = buffer.drain(200)
    expect(drained).toHaveLength(3)
    expect(drained[1]?.pcm.every((sample) => sample === 0)).toBe(true)
    expect(buffer.stats.lost).toBe(1)
  })

  it('drops a frame that arrives after its slot has already played', () => {
    const buffer = new JitterBuffer({ sampleRate: 8000, targetMs: 80, frameMs: 20 })
    buffer.push({ pcm: new Int16Array(160), sampleRate: 8000, timestampMs: 0 })
    buffer.drain(200)
    buffer.push({ pcm: new Int16Array(160), sampleRate: 8000, timestampMs: 0 })
    expect(buffer.stats.late).toBe(1)
  })
})

/* ---------------------------------------------------------------- the pacer */

describe('OutboundPacer', () => {
  interface FakeClock {
    now: () => number
    advance: (ms: number) => void
    setTimer: (fn: () => void, ms: number) => TimerHandle
    clearTimer: (handle: TimerHandle) => void
  }

  function fakeClock(): FakeClock {
    let current = 0
    let nextId = 1
    const timers = new Map<number, { at: number; fn: () => void }>()
    return {
      now: () => current,
      setTimer: (fn, ms) => {
        const id = nextId
        nextId += 1
        timers.set(id, { at: current + ms, fn })
        return id as unknown as TimerHandle
      },
      clearTimer: (handle) => {
        timers.delete(handle as unknown as number)
      },
      advance: (ms) => {
        const target = current + ms
        for (;;) {
          const due = [...timers.entries()]
            .filter(([, timer]) => timer.at <= target)
            .sort((a, b) => a[1].at - b[1].at)[0]
          if (due === undefined) break
          timers.delete(due[0])
          current = due[1].at
          due[1].fn()
        }
        current = target
      },
    }
  }

  it('keeps a bounded lead instead of dumping the whole response', () => {
    const clock = fakeClock()
    const sent: Uint8Array[] = []
    const pacer = new OutboundPacer({
      chunkMs: 100,
      leadMs: 200,
      send: (chunk) => sent.push(chunk),
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })

    // Five seconds of audio arriving at once.
    pacer.enqueue(Array.from({ length: 50 }, () => new Uint8Array(1600)))
    expect(sent.length).toBe(2)
    expect(pacer.queuedChunks).toBe(48)

    clock.advance(1000)
    expect(sent.length).toBeGreaterThanOrEqual(10)
    expect(sent.length).toBeLessThanOrEqual(13)
  })

  it('reports playedMs as elapsed time capped by what was actually sent', () => {
    const clock = fakeClock()
    const pacer = new OutboundPacer({
      chunkMs: 100,
      leadMs: 200,
      send: () => undefined,
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    pacer.enqueue(Array.from({ length: 20 }, () => new Uint8Array(1600)))
    // 200 ms handed over, no time elapsed: nothing has been heard yet.
    expect(pacer.playedMs()).toBe(0)
    clock.advance(450)
    // Never claims more than real time allows.
    expect(pacer.playedMs()).toBeLessThanOrEqual(450)
    expect(pacer.playedMs()).toBeGreaterThan(300)
  })

  it('prefers an acknowledged mark over the wall-clock estimate', () => {
    const clock = fakeClock()
    const marks: string[] = []
    const pacer = new OutboundPacer({
      chunkMs: 100,
      leadMs: 200,
      useMarks: true,
      send: (_chunk, mark) => {
        if (mark !== null) marks.push(mark)
      },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    pacer.enqueue(Array.from({ length: 5 }, () => new Uint8Array(1600)))
    expect(marks).toHaveLength(2)
    pacer.acknowledgeMark(marks[1] as string)
    expect(pacer.playedMs()).toBe(200)
  })

  it('discards the queue on clear and stops counting', () => {
    const clock = fakeClock()
    let sends = 0
    const pacer = new OutboundPacer({
      chunkMs: 100,
      leadMs: 200,
      send: () => {
        sends += 1
      },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    pacer.enqueue(Array.from({ length: 30 }, () => new Uint8Array(1600)))
    const before = sends
    pacer.clear()
    clock.advance(2000)
    expect(sends).toBe(before)
    expect(pacer.queuedChunks).toBe(0)
    expect(pacer.isSpeaking).toBe(false)
    expect(pacer.playedMs()).toBe(0)
  })

  it('goes quiet only after the last chunk has finished playing', () => {
    const clock = fakeClock()
    let drained = 0
    const pacer = new OutboundPacer({
      chunkMs: 100,
      leadMs: 200,
      send: () => undefined,
      onDrained: () => {
        drained += 1
      },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    pacer.enqueue([new Uint8Array(1600), new Uint8Array(1600)])
    expect(pacer.isSpeaking).toBe(true)
    clock.advance(150)
    expect(pacer.isSpeaking).toBe(true)
    clock.advance(100)
    expect(drained).toBe(1)
    expect(pacer.isSpeaking).toBe(false)
  })
})

/* -------------------------------------------------------------- the synth */

describe('synthesizeSpeech', () => {
  it('lasts about as long as the sentence takes to say', () => {
    const text = 'Good morning, you are speaking with an AI assistant for Luxe Fitness Studio.'
    const duration = spokenDurationMs(text)
    // 12 words at 2.8 words/sec is a bit over four seconds.
    expect(duration).toBeGreaterThan(3800)
    expect(duration).toBeLessThan(5000)
    const pcm = synthesizeSpeech(text, { sampleRate: 24000 })
    expect(pcm.length).toBe(Math.round((24000 * duration) / 1000))
  })

  it('is deterministic, so an audio assertion is stable', () => {
    const first = synthesizeSpeech('four thirty works', { sampleRate: 8000 })
    const second = synthesizeSpeech('four thirty works', { sampleRate: 8000 })
    expect([...first]).toEqual([...second])
  })

  it('starts and ends near silence, so chunk boundaries do not click', () => {
    const pcm = synthesizeSpeech('one moment', { sampleRate: 8000 })
    expect(Math.abs(pcm[0] ?? 0)).toBeLessThan(400)
    expect(Math.abs(pcm[pcm.length - 1] ?? 0)).toBeLessThan(400)
  })
})
