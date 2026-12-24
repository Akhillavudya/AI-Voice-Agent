#!/usr/bin/env node
/**
 * `pnpm agent:eval` — run the golden set and print a pass/fail table.
 *
 * Exits non-zero on any failure, so it can gate a release the way MASTER-PLAN 9.2 asks:
 * all scenarios pass before anything ships.
 *
 * Flags:
 *   --only <substring>   run scenarios whose name contains this
 *   --tag <tag>          run scenarios carrying this tag
 *   --verbose            print every transcript, not just the failures
 *   --json               machine-readable output for CI
 */

import { runScenario, type ScenarioResult } from '../eval/harness'
import { GOLDEN_SET } from '../eval/scenarios'
import { formatReport, summarise } from '../eval/report'
import { parseArgs } from './bootstrap'

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const only = args.flags.get('only')
  const tag = args.flags.get('tag')

  const selected = GOLDEN_SET.filter((item) => {
    if (only !== undefined && !item.name.toLowerCase().includes(only.toLowerCase())) return false
    if (tag !== undefined && !(item.tags ?? []).includes(tag)) return false
    return true
  })

  if (selected.length === 0) {
    process.stderr.write('no scenarios matched\n')
    process.exitCode = 1
    return
  }

  // Sequential rather than parallel: each scenario builds its own world, so they are
  // independent, but a readable table beats a fast one for something a person reads.
  const results: ScenarioResult[] = []
  for (const item of selected) results.push(await runScenario(item))

  if (args.flags.get('json') === 'true') {
    process.stdout.write(
      `${JSON.stringify(
        {
          ...summarise(results),
          results: results.map((result) => ({
            name: result.scenario.name,
            passed: result.passed,
            failures: result.failures,
            tools: result.toolNames,
            durationMs: result.durationMs,
          })),
        },
        null,
        2,
      )}\n`,
    )
  } else {
    process.stdout.write(
      formatReport(results, { verbose: args.flags.get('verbose') === 'true' }),
    )
  }

  if (results.some((result) => !result.passed)) process.exitCode = 1
}

main().catch((error: unknown) => {
  process.stderr.write(`${String(error)}\n`)
  process.exitCode = 1
})
