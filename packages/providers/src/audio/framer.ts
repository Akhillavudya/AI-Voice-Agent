/**
 * The outbound framer, VOICE.md §4.1.
 *
 * The engine emits audio in whatever chunk size it feels like — often 20-200 ms, never
 * aligned to 320 bytes. Ragged frames cause clicks and dropouts, and some providers drop
 * the whole message. So the framer accumulates bytes and emits only whole chunks.
 *
 * The remainder is **carried forward, never zero-padded**. Padding inserts 1-19 ms of
 * silence into the middle of a word, ten times a second. The one place padding is
 * correct is `flush()` at end of turn, because that silence lands after the speech
 * rather than inside it.
 */

import { bytesFromPcm16, concatBytes } from './pcm'

export interface FramerOptions {
  /** The chunk actually sent. 1,600 bytes = 100 ms of 8 kHz PCM16 for Exotel. */
  readonly chunkBytes: number
  /** The multiple every payload must be. 320 for Exotel slin, 160 for mu-law. */
  readonly alignBytes: number
  /** The byte value silence encodes to. 0 for PCM16, 0xFF for mu-law. */
  readonly silenceByte?: number
}

export class OutboundFramer {
  private readonly chunkBytes: number
  private readonly alignBytes: number
  private readonly silenceByte: number
  private remainder: Uint8Array = new Uint8Array(0)

  constructor(options: FramerOptions) {
    if (options.chunkBytes % options.alignBytes !== 0) {
      throw new Error(
        `chunkBytes ${options.chunkBytes} must be a multiple of alignBytes ${options.alignBytes}`,
      )
    }
    this.chunkBytes = options.chunkBytes
    this.alignBytes = options.alignBytes
    this.silenceByte = options.silenceByte ?? 0
  }

  get pendingBytes(): number {
    return this.remainder.byteLength
  }

  pushPcm(pcm: Int16Array): Uint8Array[] {
    return this.pushBytes(bytesFromPcm16(pcm))
  }

  pushBytes(bytes: Uint8Array): Uint8Array[] {
    const buffer = this.remainder.byteLength === 0 ? bytes : concatBytes([this.remainder, bytes])
    const chunks: Uint8Array[] = []
    let offset = 0
    while (buffer.byteLength - offset >= this.chunkBytes) {
      chunks.push(buffer.slice(offset, offset + this.chunkBytes))
      offset += this.chunkBytes
    }
    this.remainder = buffer.slice(offset)
    return chunks
  }

  /** End of turn: emit what is left, padded up to the alignment boundary. */
  flush(): Uint8Array | null {
    if (this.remainder.byteLength === 0) return null
    const padded = Math.ceil(this.remainder.byteLength / this.alignBytes) * this.alignBytes
    const out = new Uint8Array(padded).fill(this.silenceByte)
    out.set(this.remainder, 0)
    this.remainder = new Uint8Array(0)
    return out
  }

  /** Barge-in step 1: discard everything not yet sent. No padding, no flush. */
  clear(): void {
    this.remainder = new Uint8Array(0)
  }
}
