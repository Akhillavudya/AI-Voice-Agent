/**
 * The pass/fail table.
 *
 * Two audiences: a developer who wants the one failing scenario's transcript, and a
 * release check that wants a number. So the table is terse, failures print their reason
 * and their transcript, and the last line is the pass rate — the thing MASTER-PLAN 9.2
 * says to track over time.
 */

import type { ScenarioResult } from './harness'

const ESC = String.fromCharCode(27)
const DIM = `${ESC}[2m`
const BOLD = `${ESC}[1m`
const GREEN = `${ESC}[32m`
const RED = `${ESC}[31m`
const RESET = `${ESC}[0m`

export interface ReportOptions {
  /** Print the transcript of every scenario, not just the failures. */
  readonly verbose?: boolean
  readonly colour?: boolean
}

export function formatReport(
  results: readonly ScenarioResult[],
  options: ReportOptions = {},
): string {
  const colour = options.colour ?? true
  const paint = (code: string, text: string): string => (colour ? `${code}${text}${RESET}` : text)

  const width = Math.max(...results.map((result) => result.scenario.name.length), 20)
  const lines: string[] = []

  lines.push('')
  lines.push(paint(BOLD, `Nova agent eval — ${results.length} scenarios`))
  lines.push('')

  for (const result of results) {
    const mark = result.passed ? paint(GREEN, 'PASS') : paint(RED, 'FAIL')
    const tools = result.toolNames.length === 0 ? '—' : result.toolNames.join(' → ')
    lines.push(
      `  ${mark}  ${result.scenario.name.padEnd(width)}  ${paint(DIM, `${String(result.durationMs).padStart(4)}ms  ${tools}`)}`,
    )
    for (const failure of result.failures) lines.push(`        ${paint(RED, failure)}`)
    if (!result.passed || options.verbose === true) {
      for (const line of result.transcript) {
        const who = line.who === 'agent' ? 'nova ' : 'call '
        lines.push(paint(DIM, `        ${who}| ${line.text.replace(/\n/g, ' ')}`))
      }
    }
  }

  const passed = results.filter((result) => result.passed).length
  const rate = results.length === 0 ? 0 : Math.round((passed / results.length) * 100)
  lines.push('')
  lines.push(
    `  ${paint(BOLD, `${passed}/${results.length} passed`)} ${paint(DIM, `(${rate}%)`)}`,
  )
  lines.push('')

  return lines.join('\n')
}

export function summarise(results: readonly ScenarioResult[]): {
  readonly total: number
  readonly passed: number
  readonly failed: readonly string[]
} {
  return {
    total: results.length,
    passed: results.filter((result) => result.passed).length,
    failed: results.filter((result) => !result.passed).map((result) => result.scenario.name),
  }
}
