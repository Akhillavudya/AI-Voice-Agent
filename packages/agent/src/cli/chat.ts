#!/usr/bin/env node
/**
 * `pnpm agent:chat --business luxe-fitness` — talk to the agent in a terminal.
 *
 * This is the fastest loop in the project: no phone, no audio, no database, no keys. It
 * shows every tool call with its arguments, its result and how long it took, so a wrong
 * answer is traced to the tool that produced it in the same second you hear it.
 *
 * Meta commands (type `/help`): inspect the tool log, the transcript, and the state of
 * the world; move the clock; start over.
 */

import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { ConversationRunner, type AgentTurn } from '../runner'
import { parseArgs, setupCall } from './bootstrap'
import { buildWorld, BUSINESS_SLUG, DEFAULT_NOW } from '../testing/world'
import { estimateTokens } from '../prompt'
import type { World } from '../testing/world'

const DIM = '\u001b[2m'
const BOLD = '\u001b[1m'
const CYAN = '\u001b[36m'
const GREEN = '\u001b[32m'
const RED = '\u001b[31m'
const YELLOW = '\u001b[33m'
const RESET = '\u001b[0m'

const HELP = `
${BOLD}commands${RESET}
  /help              this
  /tools             every tool call this call has made
  /prompt            the assembled system prompt, with its token estimate
  /transcript        the raw message list the model sees
  /state             appointments, leads and holds in the world
  /now <iso>         move the clock, e.g. /now 2026-08-24T18:00:00+05:30
  /restart           new call, same world (keeps bookings)
  /reset             new call, fresh world
  /quit              exit
`

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const slug = args.flags.get('business') ?? BUSINESS_SLUG
  const callerPhone = args.flags.get('from') ?? '+919876543210'
  const nowFlag = args.flags.get('now')
  const now = nowFlag === undefined ? DEFAULT_NOW : new Date(nowFlag)

  if (Number.isNaN(now.getTime())) {
    process.stderr.write(`${RED}--now is not a date I can read: ${String(nowFlag)}${RESET}\n`)
    process.exitCode = 1
    return
  }

  let world = buildWorld({ now })
  let setup = await setupCall({ world, slug, callerPhone })
  let runner = new ConversationRunner(setup.world.deps, setup.llm, setup.session, {
    onFiller: (tool) => print(`${DIM}(one moment — ${tool} is slow)${RESET}`),
    onInvalidResult: (tool, issues) =>
      print(`${RED}  !! ${tool} returned something its schema rejects: ${compact(issues, 300)}${RESET}`),
  })

  banner(setup.world, slug, callerPhone, setup.session.systemPrompt)
  render(await runner.greet())

  // The async-iterator form rather than `readline/promises`: it is the one that behaves
  // the same whether stdin is a terminal or a pipe, and piping a script of caller turns
  // into this CLI is how most of the debugging in this phase actually happened.
  const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY === true })
  const prompt = (): void => {
    stdout.write(`${BOLD}${GREEN}you>${RESET} `)
  }

  prompt()
  for await (const raw of rl) {
    const line = raw.trim()

    if (line === '/quit' || line === '/exit') break

    if (line.startsWith('/')) {
      const [command = '', ...rest] = line.split(/\s+/)
      if (command === '/restart' || command === '/reset') {
        if (command === '/reset') world = buildWorld({ now: world.deps.clock.now() })
        setup = await setupCall({ world, slug, callerPhone })
        runner = new ConversationRunner(setup.world.deps, setup.llm, setup.session)
        print(`${DIM}— new call —${RESET}`)
        render(await runner.greet())
      } else {
        handleMeta(command, rest.join(' '), world, runner, setup.session.systemPrompt)
      }
      prompt()
      continue
    }

    // An empty line is silence on the line, which is a scenario the agent handles.
    render(await runner.say(line))

    if (runner.ended) {
      print(`${DIM}— call ended (${runner.transcript.length} messages) — /restart to go again —${RESET}`)
    }
    prompt()
  }

  rl.close()
}

function banner(world: World, slug: string, from: string, prompt: string): void {
  print('')
  print(`${BOLD}Nova Reception — agent chat${RESET}  ${DIM}(mock provider, in-memory world)${RESET}`)
  print(
    `${DIM}business${RESET} ${slug}   ${DIM}caller${RESET} ${from}   ${DIM}now${RESET} ${world.deps.clock
      .now()
      .toISOString()}   ${DIM}prompt${RESET} ~${estimateTokens(prompt)} tokens`,
  )
  print(`${DIM}/help for commands${RESET}`)
  print('')
}

function render(turn: AgentTurn): void {
  for (const call of turn.toolCalls) {
    const status = call.result.ok ? `${GREEN}ok${RESET}` : `${RED}${call.result.code}${RESET}`
    print(`${DIM}  → ${call.name}(${compact(call.args)}) ${status}${RESET}`)
    print(`${DIM}    ${compact(call.result.ok ? call.result.data : call.result.message, 160)}${RESET}`)
  }
  if (turn.text.length > 0) print(`${BOLD}${CYAN}nova>${RESET} ${turn.text}`)
  if (turn.ended) print(`${DIM}  [call ended: ${turn.endReason ?? 'unknown'}]${RESET}`)
  print('')
}

function handleMeta(
  command: string,
  argument: string,
  world: World,
  runner: ConversationRunner,
  prompt: string,
): void {
  switch (command) {
    case '/help':
      print(HELP)
      return

    case '/tools': {
      if (runner.tools.calls.length === 0) print(`${DIM}no tool calls yet${RESET}`)
      for (const record of runner.tools.calls) {
        const status = record.result.ok ? `${GREEN}ok${RESET}` : `${RED}${record.result.code}${RESET}`
        print(
          `${DIM}turn ${record.turnSeq}${RESET} ${record.name} ${status} ${DIM}${record.durationMs}ms${record.cached ? ' cached' : ''}${RESET}`,
        )
        print(`  ${DIM}args${RESET} ${compact(record.args, 200)}`)
      }
      return
    }

    case '/prompt':
      print(`${DIM}~${estimateTokens(prompt)} tokens${RESET}\n${prompt}`)
      return

    case '/transcript':
      print(JSON.stringify(runner.transcript, null, 2))
      return

    case '/state': {
      print(`${BOLD}appointments${RESET}`)
      for (const row of world.appointments.rows) {
        print(`  ${row.id} ${row.status} ${row.startsAt.toISOString()} staff=${row.staffId}`)
      }
      print(`${BOLD}leads${RESET}`)
      for (const row of world.leads.rows) print(`  ${row.id} ${row.name} ${row.phone} ${row.interest}`)
      print(`${BOLD}live holds${RESET}`)
      for (const row of world.holds.live(world.businessId, world.deps.clock.now())) {
        print(`  ${row.token} ${row.startsAt.toISOString()} staff=${row.staffId}`)
      }
      print(`${BOLD}escalations${RESET}`)
      for (const event of world.escalation.events) print(`  ${event.kind} ${event.reason}`)
      return
    }

    case '/now': {
      const next = new Date(argument)
      if (Number.isNaN(next.getTime())) {
        print(`${YELLOW}not a date: ${argument}${RESET}`)
        return
      }
      world.clock.set(next)
      print(`${DIM}clock is now ${next.toISOString()}${RESET}`)
      return
    }

    default:
      print(`${YELLOW}unknown command ${command}${RESET}${HELP}`)
  }
}

function compact(value: unknown, limit = 120): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text === undefined) return 'undefined'
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function print(line: string): void {
  stdout.write(`${line}\n`)
}

main().catch((error: unknown) => {
  process.stderr.write(`${RED}${String(error)}${RESET}\n`)
  process.exitCode = 1
})
