/**
 * Tenant scoping — layer 2 of tenant isolation (DATABASE.md §6).
 *
 * Layer 1 is RLS in the database. It is correct but *quiet*: an unscoped query returns
 * zero rows rather than an error, which reaches a user as an empty dashboard nobody can
 * explain. This module is the loud half.
 *
 *   withTenant(businessId, fn)   opens a transaction, sets app.business_id inside it,
 *                                and runs fn with the scoped client
 *   createTenantGuard()          a Prisma extension that throws TenantScopeError when a
 *                                tenant model is queried with no scope open
 *
 * Two details this file exists to get right:
 *
 *   1. `set_config('app.business_id', $1, true)` — not `SET LOCAL`. SET LOCAL cannot
 *      take a bind parameter, so using it means interpolating the id into the SQL
 *      string: an injection shape, even though businessId is internal today. The third
 *      argument `true` makes the setting transaction-local, which is essential behind a
 *      connection pool — otherwise it leaks to whoever borrows the connection next.
 *
 *   2. It must be a transaction. Outside one, "transaction-local" means nothing.
 *
 * Known limit, stated rather than hidden: the guard detects the *absence* of a scope,
 * not the use of the wrong client. Calling `prisma.appointment.findMany()` (the
 * un-transactional client) from inside `withTenant` passes the guard, runs on a
 * different connection where app.business_id is unset, and is then caught by RLS —
 * quietly, as zero rows. Pass the `tx` you were given.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { Prisma } from '@prisma/client'
import type { NovaPrismaClient } from './client'
import { TenantScopeConflictError, TenantScopeError, assertBusinessId } from './errors'
import { isTenantModel } from './tenant-tables'

/**
 * A Prisma client bound to one transaction. This is the deny-list Prisma itself applies
 * to an interactive transaction client, spelled out so we do not import from
 * `@prisma/client/runtime`.
 */
export type TenantClient = Omit<
  NovaPrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>

/**
 * The identity scope. Resolving "which businesses does this user belong to?" happens
 * before any business is chosen, so it cannot use a tenant scope — but it must not be
 * an unscoped free-for-all either. `app.user_id` drives a second RLS policy on
 * `businesses` and `memberships` that admits exactly the caller's own memberships.
 */
type Scope =
  | { readonly kind: 'tenant'; readonly businessId: string; readonly tx: TenantClient }
  | { readonly kind: 'user'; readonly userId: string; readonly tx: TenantClient }

/** The only models a user scope may touch. Everything else needs a business. */
const USER_SCOPE_MODELS: ReadonlySet<string> = new Set(['Business', 'Membership'])

/**
 * One AsyncLocalStorage for the whole process, cached on globalThis.
 *
 * Not paranoia. A bundler routinely produces more than one copy of this module — Next
 * compiles the middleware, the server components, and the route handlers in separate
 * layers — while `client.ts` hands every copy the *same* Prisma client through its own
 * globalThis cache. A per-copy storage then means the guard reads one store and
 * `withTenant` wrote to another, and every scoped query throws TenantScopeError from
 * inside a perfectly correct scope.
 */
const globalForScope = globalThis as unknown as { novaTenantScope?: AsyncLocalStorage<Scope> }

const scopeStorage: AsyncLocalStorage<Scope> = (globalForScope.novaTenantScope ??=
  new AsyncLocalStorage<Scope>())

/* ------------------------------------------------------------------ the guard */

/**
 * A function rather than a const so that the import cycle with `client.ts` — which
 * needs this at module-evaluation time — resolves regardless of which module an
 * application happens to import first. Function declarations hoist; consts do not.
 */
export function createTenantGuard() {
  return Prisma.defineExtension({
    name: 'nova-tenant-guard',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (isTenantModel(model)) {
            const scope = scopeStorage.getStore()

            if (scope === undefined) throw new TenantScopeError(model, operation)

            if (scope.kind === 'user' && !USER_SCOPE_MODELS.has(model)) {
              throw new TenantScopeError(model, operation)
            }
          }

          return query(args)
        },
      },
    },
  })
}

/* -------------------------------------------------------------- scope readers */

/** The business id of the open tenant scope, or undefined. Diagnostics only. */
export function currentBusinessId(): string | undefined {
  const scope = scopeStorage.getStore()
  return scope?.kind === 'tenant' ? scope.businessId : undefined
}

/** True when a tenant scope is open. */
export function hasTenantScope(): boolean {
  return scopeStorage.getStore()?.kind === 'tenant'
}

/* ------------------------------------------------------------------- options */

export interface ScopeOptions {
  /** Defaults to the shared singleton from `client.ts`. Tests pass their own. */
  readonly client?: NovaPrismaClient
  /** Milliseconds to wait for a connection. Prisma default: 2000. */
  readonly maxWaitMs?: number
  /** Milliseconds the transaction may run. Prisma default: 5000. */
  readonly timeoutMs?: number
  readonly isolationLevel?: Prisma.TransactionIsolationLevel
}

/**
 * Resolved at call time, by dynamic import, so that this module and `client.ts` can
 * refer to each other without a module-evaluation cycle.
 */
async function resolveClient(options: ScopeOptions): Promise<NovaPrismaClient> {
  if (options.client) return options.client
  const { prisma } = await import('./client')
  return prisma
}

function transactionOptions(options: ScopeOptions): {
  maxWait?: number
  timeout?: number
  isolationLevel?: Prisma.TransactionIsolationLevel
} {
  const resolved: {
    maxWait?: number
    timeout?: number
    isolationLevel?: Prisma.TransactionIsolationLevel
  } = {}
  if (options.maxWaitMs !== undefined) resolved.maxWait = options.maxWaitMs
  if (options.timeoutMs !== undefined) resolved.timeout = options.timeoutMs
  if (options.isolationLevel !== undefined) resolved.isolationLevel = options.isolationLevel
  return resolved
}

/* ---------------------------------------------------------------- withTenant */

/**
 * Run `fn` inside a transaction scoped to one business.
 *
 * Re-entrant with the same id: a nested call reuses the open transaction rather than
 * opening a second one, so a repository function can call another without either
 * needing to know whether it is the outermost. A nested call naming a *different*
 * business throws — app.business_id is transaction-local, so the inner scope would
 * silently inherit the outer one, and silently reading the wrong tenant's data is the
 * exact failure this module exists to prevent.
 */
export async function withTenant<T>(
  businessId: string,
  fn: (tx: TenantClient) => Promise<T>,
  options: ScopeOptions = {},
): Promise<T> {
  assertBusinessId(businessId)

  const open = scopeStorage.getStore()
  if (open?.kind === 'tenant') {
    if (open.businessId !== businessId) {
      throw new TenantScopeConflictError(open.businessId, businessId)
    }
    return fn(open.tx)
  }

  const client = await resolveClient(options)

  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.business_id', ${businessId}, true)`
    return scopeStorage.run({ kind: 'tenant', businessId, tx }, () => fn(tx))
  }, transactionOptions(options))
}

/* ------------------------------------------------------------------ withUser */

/**
 * Run `fn` inside a transaction scoped to one *user*, for the identity lookups that
 * necessarily precede choosing a business: "which businesses is this person a member
 * of?" Only `Business` and `Membership` are reachable, and only the caller's own rows,
 * enforced by the `identity_*` RLS policies rather than by this function.
 *
 * The session callback in apps/web uses this. Nothing else should need it.
 */
export async function withUser<T>(
  userId: string,
  fn: (tx: TenantClient) => Promise<T>,
  options: ScopeOptions = {},
): Promise<T> {
  assertBusinessId(userId) // same shape check: a uuid, before it reaches set_config

  const open = scopeStorage.getStore()
  if (open?.kind === 'user' && open.userId === userId) return fn(open.tx)

  const client = await resolveClient(options)

  return client.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`
    return scopeStorage.run({ kind: 'user', userId, tx }, () => fn(tx))
  }, transactionOptions(options))
}
