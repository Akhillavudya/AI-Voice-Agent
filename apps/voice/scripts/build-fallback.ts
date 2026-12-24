/**
 * Generates `assets/fallback-8k.pcm`, the level-6 audio.
 *
 * Run at build time, never at failure time — that is the entire point of the file
 * existing (MASTER-PLAN 5.7). Committed to the repo so a fresh clone in mock mode has it
 * without running anything.
 *
 *     pnpm --filter @nova/voice build:fallback
 *
 * The content is a short apology tone rather than synthesised speech, deliberately: a
 * real deployment replaces this file with a recording of a human reading the tenant's own
 * apology line, and a placeholder that sounds like a placeholder is less likely to ship.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bytesFromPcm16, clampSample } from '@nova/providers/audio'

const SAMPLE_RATE = 8000
const DURATION_MS = 2_600

/** Two descending tones and a pause — the universal "something went wrong" cadence. */
function buildTone(): Int16Array {
  const total = Math.round((SAMPLE_RATE * DURATION_MS) / 1000)
  const out = new Int16Array(total)
  const notes = [
    { startMs: 0, endMs: 500, hz: 520 },
    { startMs: 600, endMs: 1200, hz: 392 },
  ]

  for (const note of notes) {
    const from = Math.round((SAMPLE_RATE * note.startMs) / 1000)
    const to = Math.round((SAMPLE_RATE * note.endMs) / 1000)
    const length = to - from
    for (let i = 0; i < length; i += 1) {
      const progress = i / length
      const fade = Math.min(1, progress * 20, (1 - progress) * 20)
      out[from + i] = clampSample(
        0.22 * 32767 * fade * Math.sin((2 * Math.PI * note.hz * i) / SAMPLE_RATE),
      )
    }
  }
  return out
}

async function main(): Promise<void> {
  const dir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'assets')
  await mkdir(dir, { recursive: true })
  const path = resolve(dir, 'fallback-8k.pcm')
  await writeFile(path, bytesFromPcm16(buildTone()))
  console.warn(`wrote ${path}`)
}

void main()
