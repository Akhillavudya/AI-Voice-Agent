/**
 * The 50 ms budget from MASTER-PLAN 5.3, asserted rather than merely measured.
 *
 * `bench/availability.bench.ts` reports the number for a human. This file fails the
 * build when the number gets worse, which is the part that actually protects the
 * latency budget in 3.2 — a benchmark nobody runs is a benchmark nobody notices
 * regressing.
 *
 * The assertion is on the *median* of many runs, not the worst, because a CI box will
 * occasionally lose the CPU to something else and a max-based assertion on shared
 * hardware is a flaky test. The maximum is checked too, at a deliberately loose
 * multiple, so a genuine order-of-magnitude regression still cannot slip through.
 */

import { describe, expect, it } from 'vitest'
import { computeAvailability } from '../src/availability'
import { clearOffsetCache } from '../src/time/timezone'
import {
  BUDGET_MS,
  WORKLOAD_APPOINTMENTS,
  WORKLOAD_DAYS,
  WORKLOAD_STAFF,
  buildWorkload,
} from './workload'

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
    : (sorted[middle] as number)
}

describe(`availability on the 5.3 workload (${WORKLOAD_DAYS} days, ${WORKLOAD_STAFF} staff, ${WORKLOAD_APPOINTMENTS} appointments)`, () => {
  it('is the workload the plan actually describes', () => {
    // A performance test that quietly measures an easier problem is worse than none.
    const input = buildWorkload()

    expect(input.staff).toHaveLength(WORKLOAD_STAFF)
    expect(input.busy.filter((row) => row.kind === 'appointment')).toHaveLength(
      WORKLOAD_APPOINTMENTS,
    )
    expect(input.busy.some((row) => row.kind === 'hold')).toBe(true)
    expect(input.timeOff.length).toBeGreaterThan(0)
    expect(input.holidays.length).toBeGreaterThan(0)

    const result = computeAvailability(input)
    // And it must still be doing real work: thousands of candidates examined, and a
    // non-trivial number of them free.
    expect(result.candidatesConsidered).toBeGreaterThan(1_000)
    expect(result.allSlots.length).toBeGreaterThan(100)
    expect(result.slots).toHaveLength(3)
  })

  it(`stays under ${BUDGET_MS} ms`, () => {
    const input = buildWorkload()

    // Warm up: the first call pays for the timezone offset cache and for V8 deciding
    // this code is worth compiling. Neither cost is paid on a real call, where the
    // process has been answering calls for hours.
    for (let index = 0; index < 20; index += 1) computeAvailability(input)

    const samples: number[] = []
    for (let index = 0; index < 50; index += 1) {
      const started = performance.now()
      computeAvailability(input)
      samples.push(performance.now() - started)
    }

    const middle = median(samples)
    const worst = Math.max(...samples)

    // Reported so a failing run says what it actually cost, not just that it failed.
    // eslint-disable-next-line no-console
    console.log(
      `availability: median ${middle.toFixed(2)} ms, max ${worst.toFixed(2)} ms, budget ${BUDGET_MS} ms`,
    )

    expect(middle).toBeLessThan(BUDGET_MS)
    expect(worst).toBeLessThan(BUDGET_MS * 4)
  })

  it('stays under budget on a cold offset cache', () => {
    // The realistic worst case for a fresh process: the very first caller of the day,
    // before any timezone offset has been memoised.
    const input = buildWorkload()
    for (let index = 0; index < 5; index += 1) computeAvailability(input)

    clearOffsetCache()
    const started = performance.now()
    computeAvailability(input)
    const elapsed = performance.now() - started

    expect(elapsed).toBeLessThan(BUDGET_MS)
  })
})
