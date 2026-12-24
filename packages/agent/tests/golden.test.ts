/**
 * The golden set, run by `pnpm test` as well as by `pnpm agent:eval`.
 *
 * `agent:eval` is the developer's view — a table, a transcript on failure, a pass rate.
 * This is the release gate: the same scenarios, one vitest case each, failing CI on the
 * first one that regresses. They share the harness, so there is no second definition of
 * what "passing" means.
 */

import { describe, expect, it } from 'vitest'
import { GOLDEN_SET, runScenario } from '../src/eval/index'

describe('golden set', () => {
  it('has at least the thirty scenarios MASTER-PLAN 9.2 asks for', () => {
    expect(GOLDEN_SET.length).toBeGreaterThanOrEqual(30)
  })

  for (const definition of GOLDEN_SET) {
    it(definition.name, async () => {
      const result = await runScenario(definition)
      const transcript = result.transcript
        .map((line) => `${line.who === 'agent' ? 'nova' : 'call'} | ${line.text}`)
        .join('\n')

      expect(
        result.failures.join('\n'),
        `${definition.name}\ntools: ${result.toolNames.join(' → ')}\n${transcript}`,
      ).toBe('')
    })
  }
})
