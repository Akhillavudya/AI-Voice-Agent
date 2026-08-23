/**
 * The Prisma client singleton, with the tenant guard attached.
 *
 * There is deliberately no way to obtain an *unguarded* client from this package. If
 * you need to read a tenant table, open a scope; if a job legitimately needs to work
 * across tenants, it iterates business ids and opens a scope per tenant. That is a
 * slower loop and a correct one.
 *
 * The globalThis cache is the standard Next.js dev-server guard: HMR re-evaluates
 * modules, and a fresh PrismaClient per reload exhausts the connection pool within a
 * few saves.
 */

import { PrismaClient } from '@prisma/client'
import { createTenantGuard } from './tenant'

/**
 * Only LOG_LEVEL=trace turns on SQL logging. `debug` deliberately does not: a seed or a
 * dashboard page emits hundreds of statements, and burying a real warning under them is
 * how a log stops being read.
 */
function logLevels(): ('query' | 'info' | 'warn' | 'error')[] {
  const level = process.env['LOG_LEVEL']
  if (level === 'trace') return ['query', 'info', 'warn', 'error']
  if (level === 'debug') return ['info', 'warn', 'error']
  return ['warn', 'error']
}

function createPrismaClient() {
  return new PrismaClient({ log: logLevels() }).$extends(createTenantGuard())
}

export type NovaPrismaClient = ReturnType<typeof createPrismaClient>

const globalForPrisma = globalThis as unknown as { novaPrisma?: NovaPrismaClient }

export const prisma: NovaPrismaClient = globalForPrisma.novaPrisma ?? createPrismaClient()

if (process.env['NODE_ENV'] !== 'production') globalForPrisma.novaPrisma = prisma

/**
 * A client pointed at a different database, for tests that need their own connection
 * (a second concurrent transaction, a deliberately unscoped read). Callers own the
 * lifecycle and must `$disconnect()`.
 */
export function createClient(url?: string): NovaPrismaClient {
  const base = url
    ? new PrismaClient({ log: logLevels(), datasources: { db: { url } } })
    : new PrismaClient({ log: logLevels() })
  return base.$extends(createTenantGuard())
}
