/**
 * G.711 μ-law, for Twilio and Plivo.
 *
 * Decode is a 256-entry lookup table built once at module load. VOICE.md §2.4 is
 * explicit that it must not be `Math.log`: the closed form is both slower and wrong at
 * the edges of the companding curve, where the segment boundaries are defined by the
 * bit layout rather than by the continuous function it approximates.
 */

const BIAS = 0x84
const CLIP = 32635

/** Built from the standard segment decode, once. */
const DECODE_TABLE: Int16Array = (() => {
  const table = new Int16Array(256)
  for (let byte = 0; byte < 256; byte += 1) {
    const inverted = ~byte & 0xff
    const sign = inverted & 0x80
    const exponent = (inverted >> 4) & 0x07
    const mantissa = inverted & 0x0f
    let magnitude = ((mantissa << 3) + BIAS) << exponent
    magnitude -= BIAS
    table[byte] = sign !== 0 ? -magnitude : magnitude
  }
  return table
})()

/** Exponent lookup for encode: the segment a magnitude falls into. */
const EXPONENT_TABLE: Uint8Array = (() => {
  const table = new Uint8Array(256)
  table[0] = 0
  table[1] = 0
  for (let i = 2; i < 4; i += 1) table[i] = 1
  for (let i = 4; i < 8; i += 1) table[i] = 2
  for (let i = 8; i < 16; i += 1) table[i] = 3
  for (let i = 16; i < 32; i += 1) table[i] = 4
  for (let i = 32; i < 64; i += 1) table[i] = 5
  for (let i = 64; i < 128; i += 1) table[i] = 6
  for (let i = 128; i < 256; i += 1) table[i] = 7
  return table
})()

export function mulawDecodeSample(byte: number): number {
  return DECODE_TABLE[byte & 0xff]!
}

export function mulawEncodeSample(sample: number): number {
  let value = sample
  const sign = value < 0 ? 0x80 : 0
  if (sign !== 0) value = -value
  if (value > CLIP) value = CLIP
  value += BIAS

  const exponent = EXPONENT_TABLE[(value >> 7) & 0xff]!
  const mantissa = (value >> (exponent + 3)) & 0x0f
  return ~(sign | (exponent << 4) | mantissa) & 0xff
}

export function mulawDecode(bytes: Uint8Array): Int16Array {
  const out = new Int16Array(bytes.length)
  for (let i = 0; i < bytes.length; i += 1) out[i] = DECODE_TABLE[bytes[i]!]!
  return out
}

export function mulawEncode(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(pcm.length)
  for (let i = 0; i < pcm.length; i += 1) out[i] = mulawEncodeSample(pcm[i]!)
  return out
}

/** μ-law silence is 0xFF, not 0x00. Padding a frame with zeros is full-scale noise. */
export const MULAW_SILENCE = 0xff
