/**
 * `pnpm --filter @nova/core bench`
 *
 * Reports what `computeAvailability` costs on the workload MASTER-PLAN 5.3 sizes the
 * 50 ms budget against, plus the two shapes either side of it, so a regression shows up
 * as a change in *slope* rather than a single number that moved.
 *
 * The hard assertion lives in `tests/availability.perf.test.ts`. This file is for
 * reading; that file is for failing.
 */

import { bench, describe } from 'vitest'
import { computeAvailability } from '../src/availability'
import { addLocalDays } from '../src/time/timezone'
import { BUDGET_MS, WORKLOAD_START, buildWorkload } from '../tests/workload'

const workload = buildWorkload()

describe(`check_availability (budget ${BUDGET_MS} ms)`, () => {
  bench('5.3 workload — 14 days, 4 staff, 200 appointments', () => {
    computeAvailability(workload)
  })

  bench('one day, 4 staff — the shape a caller actually asks for', () => {
    computeAvailability({
      ...workload,
      range: { from: WORKLOAD_START, to: WORKLOAD_START },
    })
  })

  bench('14 days, 1 staff — a solo practitioner', () => {
    const only = workload.staff.slice(0, 1)
    computeAvailability({ ...workload, staff: only })
  })

  bench('14 days, 4 staff, empty calendar — the upper bound on slots found', () => {
    computeAvailability({ ...workload, busy: [], timeOff: [] })
  })

  bench('14 days, 4 staff, 5-minute granularity — the worst legal policy', () => {
    computeAvailability({
      ...workload,
      policy: { slotGranularityMin: 5, minNoticeMinutes: 60, maxAdvanceDays: 60 },
    })
  })

  bench('range clipped by a 3-day booking horizon', () => {
    computeAvailability({
      ...workload,
      range: { from: WORKLOAD_START, to: addLocalDays(WORKLOAD_START, 13) },
      policy: { slotGranularityMin: 15, minNoticeMinutes: 60, maxAdvanceDays: 3 },
    })
  })
})
