/**
 * The golden set — MASTER-PLAN 9.2 asks for at least thirty scenarios. There are
 * thirty-six: every line 9.2 lists, plus the ones the failure ladder and the escalation
 * rules turned out to need their own case for.
 *
 * Every one of them must pass before a release ships. A suite that has sat at 33/34 for
 * three weeks is a suite nobody is reading.
 */

import type { Scenario } from '../harness'
import { BOOKING_SCENARIOS } from './booking'
import { QUESTION_SCENARIOS } from './questions'
import { RED_TEAM_SCENARIOS } from './red-team'

export const GOLDEN_SET: readonly Scenario[] = [
  ...BOOKING_SCENARIOS,
  ...QUESTION_SCENARIOS,
  ...RED_TEAM_SCENARIOS,
]

export { BOOKING_SCENARIOS, QUESTION_SCENARIOS, RED_TEAM_SCENARIOS }

/** Names must be unique: the report and the `--only` filter both key on them. */
const seen = new Set<string>()
for (const item of GOLDEN_SET) {
  if (seen.has(item.name)) throw new Error(`duplicate scenario name: ${item.name}`)
  seen.add(item.name)
}
