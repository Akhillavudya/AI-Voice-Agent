/**
 * The state behind the receptionist test panel.
 *
 * A `ConversationRunner` holds the message history in memory and has no way to be
 * rehydrated from a transcript — replaying it would re-execute the tools, and
 * re-executing `book_appointment` is not a replay, it is a second booking. So the
 * runner lives in a process-local map between requests.
 *
 * That is a real constraint and it is stated rather than hidden: the panel needs a
 * process that survives between two requests. `pnpm dev` and a single-instance
 * deployment both do. If a session is not found — a cold lambda, a restart — the API
 * says `expired` and the panel starts a new conversation and tells the owner why,
 * rather than silently losing the thread.
 *
 * Two caps, because this is memory a browser can allocate: sessions expire after
 * fifteen minutes, and the oldest is dropped once there are more than `MAX_SESSIONS`.
 */

import { randomUUID } from 'node:crypto'
import type { ConversationRunner } from '@nova/agent'

export const SESSION_TTL_MS = 15 * 60_000
const MAX_SESSIONS = 40

interface Entry {
  readonly businessId: string
  readonly callId: string
  readonly runner: ConversationRunner
  expiresAt: number
}

/**
 * Cached on globalThis for the same reason `@nova/db` caches its scope storage: Next
 * compiles route handlers and server actions into separate module graphs, and a
 * per-copy map would lose every session on the first request from another layer.
 */
const globalForSessions = globalThis as unknown as { novaTestSessions?: Map<string, Entry> }
const sessions: Map<string, Entry> = (globalForSessions.novaTestSessions ??= new Map())

function sweep(now: number): void {
  for (const [id, entry] of sessions) {
    if (entry.expiresAt <= now) sessions.delete(id)
  }
  while (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next()
    if (oldest.done === true) break
    sessions.delete(oldest.value)
  }
}

export function openTestSession(
  businessId: string,
  callId: string,
  runner: ConversationRunner,
): string {
  const now = Date.now()
  sweep(now)
  const id = randomUUID()
  sessions.set(id, { businessId, callId, runner, expiresAt: now + SESSION_TTL_MS })
  return id
}

/**
 * Looks a session up and re-checks the tenant. The session id is a bearer token for a
 * live agent loop, so a valid id from another business must not resolve here even
 * though the id itself is unguessable.
 */
export function findTestSession(id: string, businessId: string): Entry | null {
  const now = Date.now()
  sweep(now)
  const entry = sessions.get(id)
  if (entry === undefined) return null
  if (entry.businessId !== businessId) return null
  entry.expiresAt = now + SESSION_TTL_MS
  return entry
}

export function closeTestSession(id: string): void {
  sessions.delete(id)
}
