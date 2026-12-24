/**
 * The two byte boundaries. Nothing else in the system converts between samples and
 * bytes.
 *
 * Everything goes through a `DataView` rather than `new Int16Array(buffer)`: a Buffer
 * decoded from base64 is not guaranteed to start on a 2-byte offset, and the typed-array
 * constructor throws on a misaligned one. That failure is rare, load-dependent, and
 * presents as a call that dies four minutes in — which is the worst possible way to
 * discover it.
 */

import { BYTES_PER_SAMPLE } from './types'

/** Clamp once, on output. Never let `Int16Array` assignment wrap (VOICE.md §3.4). */
export function clampSample(value: number): number {
  if (value > 32767) return 32767
  if (value < -32768) return -32768
  return Math.round(value)
}

export function pcm16FromBytes(bytes: Uint8Array): Int16Array {
  const sampleCount = Math.floor(bytes.byteLength / BYTES_PER_SAMPLE)
  const out = new Int16Array(sampleCount)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = view.getInt16(i * BYTES_PER_SAMPLE, true)
  }
  return out
}

export function bytesFromPcm16(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(pcm.length * BYTES_PER_SAMPLE)
  const view = new DataView(out.buffer)
  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(i * BYTES_PER_SAMPLE, pcm[i]!, true)
  }
  return out
}

export function decodeBase64(payload: string): Uint8Array {
  return new Uint8Array(Buffer.from(payload, 'base64'))
}

export function encodeBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}

/** Concatenates without copying twice. Used by the framer's remainder handling. */
export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) total += chunk.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}
