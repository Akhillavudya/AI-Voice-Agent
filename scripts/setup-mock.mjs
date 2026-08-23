/**
 * `pnpm setup:mock` — step 2 of the three-command mock setup.
 *
 * Copies .env.example to .env (never overwriting an existing one), validates it, then
 * applies the schema and seeds the demo tenant.
 *
 * Phase 0: the schema and seed do not exist yet, so those steps announce themselves and
 * are skipped. This script gets its teeth in Phase 1 — the contract with the README does
 * not change.
 */

import { existsSync, copyFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const envPath = join(root, '.env')
const examplePath = join(root, '.env.example')

const say = (s) => console.warn(s)

say('')
say('  Nova Reception — mock setup')
say('')

/* ---------------------------------------------------------------- 1. the .env */

if (existsSync(envPath)) {
  say('  .env            already exists, leaving it alone')
} else {
  copyFileSync(examplePath, envPath)
  say('  .env            created from .env.example (PROVIDER_MODE=mock, zero API keys)')
}

/* ------------------------------------------------------------ 2. validate it */

const check = spawnSync('pnpm', ['env:check'], { cwd: root, stdio: 'inherit', shell: true })
if (check.status !== 0) {
  say('')
  say('  Environment validation failed. Fix the problems above and run this again.')
  say('')
  process.exit(1)
}

/* -------------------------------------------------- 3. schema + seed (Phase 1) */

const schemaExists = existsSync(join(root, 'packages', 'db', 'prisma', 'schema.prisma'))

if (schemaExists) {
  for (const task of ['db:push', 'db:seed']) {
    const r = spawnSync('pnpm', ['--filter', '@nova/db', task], {
      cwd: root,
      stdio: 'inherit',
      shell: true,
    })
    if (r.status !== 0) process.exit(r.status ?? 1)
  }
  say('')
  say('  Ready. Run  pnpm dev  and open http://localhost:3000')
  say('')
} else {
  say('')
  say('  Skipped: schema push and seed.')
  say('  packages/db/prisma/schema.prisma does not exist yet — that is Phase 1.')
  say('')
  say('  Working today:   pnpm typecheck · pnpm lint · pnpm env:check')
  say('  Needs Phase 1:   the database schema, the Luxe Fitness Studio seed')
  say('  Needs Phase 4:   /dev/call, the mic-button mock phone call')
  say('  Needs Phase 5:   the marketing site and the dashboard')
  say('')
}
