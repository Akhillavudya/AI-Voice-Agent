/**
 * Prisma CLI configuration.
 *
 * Exists for one reason: the repo keeps a single `.env` at the workspace root, and
 * the Prisma CLI only auto-loads a `.env` sitting beside the schema or in the CWD.
 * Without this, every `prisma` command run from `packages/db` fails with
 * "Environment variable not found: DATABASE_URL" — which is confusing enough to be
 * worth ten lines of config.
 *
 * Values already present in the real environment win (CI, Vercel, Railway inject
 * secrets; a stray committed .env must never override them). That is Node's own
 * `loadEnvFile` behaviour, which is why we use it rather than a dependency.
 */

import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'prisma/config'

const here = dirname(fileURLToPath(import.meta.url))
const rootEnv = resolve(here, '../../.env')

if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

/**
 * The Prisma CLI — migrate, db execute, studio — must connect as the schema owner.
 * The runtime client must not: it connects as `nova_app`, which has NOBYPASSRLS, so
 * that the RLS policies in the schema are load-bearing rather than decorative.
 *
 * DIRECT_URL is where the owner credentials live (its other documented job, the
 * unpooled endpoint on Neon, is the same connection). Swapping it in here is what
 * keeps that split from needing a different command line on every platform.
 */
if (process.env['DIRECT_URL']) process.env['DATABASE_URL'] = process.env['DIRECT_URL']

export default defineConfig({
  schema: resolve(here, 'prisma/schema.prisma'),
  migrations: {
    path: resolve(here, 'prisma/migrations'),
    seed: 'tsx prisma/seed.ts',
  },
})
