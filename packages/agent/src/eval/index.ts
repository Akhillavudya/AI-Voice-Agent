/**
 * `@nova/agent/eval` — the harness and the golden set.
 *
 * Exported as its own subpath so a release check can import the suite without pulling the
 * in-memory world into anything that runs on a real call path.
 */

export {
  assert,
  assertNoAppointments,
  onlyAppointment,
  runScenario,
  scenario,
  scriptedCaller,
} from './harness'
export type {
  CallerAgent,
  CallerLine,
  CallerTurnContext,
  Expectations,
  Scenario,
  ScenarioContext,
  ScenarioResult,
} from './harness'

export { GOLDEN_SET, BOOKING_SCENARIOS, QUESTION_SCENARIOS, RED_TEAM_SCENARIOS } from './scenarios'
export { formatReport, summarise } from './report'
export type { ReportOptions } from './report'
