/**
 * The 60-second business-context cache from MASTER-PLAN 3.1.
 *
 * "loads BusinessContext from Postgres (cached in Redis, 60s TTL)". What is cached is the
 * assembled prompt, the tool list, the voice settings and the open/closed state — the
 * things a call needs *before the first word* and that change on the order of days, not
 * seconds. Availability is emphatically not in here: MASTER-PLAN 5.3 marks steps 2 and 3
 * as cacheable and steps 4 and 5 as not, and caching a slot for sixty seconds would offer
 * a caller a time that was booked fifty seconds ago.
 *
 * Redis is optional. With `REDIS_URL` unset the cache is per-process and a call still
 * works — which is what makes `pnpm dev` with zero infrastructure a real claim
 * (CLAUDE.md #5). In production `packages/config` refuses to boot without Redis, because
 * with several voice containers a per-process cache means each one holds its own stale
 * copy and a config change appears to take effect at random.
 */

import type { AiConfigRepository, BusinessProfileRepository } from '@nova/agent'
import type { ScheduleRepository } from '@nova/core'

export const CONTEXT_TTL_SECONDS = 60

/** The slice of the dependency bundle this cache sits in front of. */
export interface ContextReaders {
  readonly profiles: BusinessProfileRepository
  readonly aiConfigs: AiConfigRepository
  readonly schedule: ScheduleRepository
}

export interface CacheStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string, ttlSeconds: number): Promise<void>
  del(key: string): Promise<void>
  close(): Promise<void>
}

/** Per-process, with real expiry. The fallback when `REDIS_URL` is unset. */
export class MemoryCacheStore implements CacheStore {
  private readonly entries = new Map<string, { value: string; expiresAt: number }>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key)
    if (entry === undefined) return Promise.resolve(null)
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return Promise.resolve(null)
    }
    return Promise.resolve(entry.value)
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 })
    return Promise.resolve()
  }

  async del(key: string): Promise<void> {
    this.entries.delete(key)
    return Promise.resolve()
  }

  async close(): Promise<void> {
    this.entries.clear()
    return Promise.resolve()
  }
}

/**
 * A cache read must never be able to fail a call.
 *
 * The whole value of the cache is saving four queries at answer time; if Redis is down,
 * doing those four queries is the correct behaviour, not a 500. Every operation here
 * swallows its error and reports a miss.
 */
export class ResilientCache {
  constructor(
    private readonly store: CacheStore,
    private readonly onError?: (error: unknown) => void,
  ) {}

  async read<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.store.get(key)
      return raw === null ? null : (JSON.parse(raw) as T)
    } catch (error: unknown) {
      this.onError?.(error)
      return null
    }
  }

  async write(key: string, value: unknown, ttlSeconds = CONTEXT_TTL_SECONDS): Promise<void> {
    try {
      await this.store.set(key, JSON.stringify(value), ttlSeconds)
    } catch (error: unknown) {
      this.onError?.(error)
    }
  }

  async invalidate(key: string): Promise<void> {
    try {
      await this.store.del(key)
    } catch (error: unknown) {
      this.onError?.(error)
    }
  }

  async close(): Promise<void> {
    try {
      await this.store.close()
    } catch (error: unknown) {
      this.onError?.(error)
    }
  }
}

/**
 * Opens a Redis store, or falls back to memory.
 *
 * `ioredis` is imported lazily so that a mock-mode process never loads it and a missing
 * optional dependency cannot stop the server booting.
 */
export async function openCacheStore(
  redisUrl: string | undefined,
  onError?: (error: unknown) => void,
): Promise<CacheStore> {
  if (redisUrl === undefined || redisUrl.length === 0) return new MemoryCacheStore()
  try {
    const { Redis } = await import('ioredis')
    const client = new Redis(redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true })
    client.on('error', (error: unknown) => onError?.(error))
    await client.connect()
    return {
      get: async (key) => client.get(key),
      set: async (key, value, ttlSeconds) => {
        await client.set(key, value, 'EX', ttlSeconds)
      },
      del: async (key) => {
        await client.del(key)
      },
      close: async () => {
        await client.quit()
      },
    }
  } catch (error: unknown) {
    onError?.(error)
    return new MemoryCacheStore()
  }
}

export function contextCacheKey(businessId: string): string {
  return `nova:ctx:v1:${businessId}`
}

/* ------------------------------------------------- the read-through wrapper */

/**
 * The four reads `openCallSession` makes before the first word, served from cache.
 *
 * Wrapping the repositories rather than caching the assembled `CallSession` is deliberate.
 * The assembled session contains the system prompt, and the prompt contains the current
 * time, whether the business is open *right now*, and the caller's name — cache that for
 * sixty seconds and the agent tells the second caller of the minute that it is Tuesday
 * 3:04 when it is 3:05, and greets them as Priya. What is stable on the order of days is
 * the profile, the config, the weekly hours and the holiday list, and those are what this
 * caches.
 *
 * Nothing else is wrapped. Availability in particular is *not* cacheable — MASTER-PLAN
 * 5.3 marks steps 4 and 5 as live — and a slot cached for sixty seconds is a time offered
 * to a caller that someone else took fifty seconds ago.
 */
export function withContextCache<T extends ContextReaders>(deps: T, cache: ResilientCache): T {
  const key = contextCacheKey

  return {
    ...deps,
    profiles: {
      ...deps.profiles,
      find: async (businessId) =>
        through(cache, `${key(businessId)}:profile`, () => deps.profiles.find(businessId)),
    },
    aiConfigs: {
      ...deps.aiConfigs,
      find: async (businessId) =>
        through(cache, `${key(businessId)}:config`, () => deps.aiConfigs.find(businessId)),
    },
    schedule: {
      ...deps.schedule,
      listBusinessHours: async (businessId) =>
        (await through(cache, `${key(businessId)}:hours`, async () =>
          deps.schedule.listBusinessHours(businessId),
        )) ?? [],
      listHolidays: async (businessId, from, to) =>
        (await through(cache, `${key(businessId)}:holidays:${from}:${to}`, async () =>
          deps.schedule.listHolidays(businessId, from, to),
        )) ?? [],
    },
  }
}

/**
 * Read, or load and remember.
 *
 * A miss is never cached: a business that does not exist yet — the row is mid-signup, the
 * replica is behind — would otherwise stay non-existent for a minute, and every call to
 * that number in that minute would fail the same way.
 */
async function through<T>(
  cache: ResilientCache,
  key: string,
  load: () => Promise<T | null>,
): Promise<T | null> {
  const hit = await cache.read<T>(key)
  if (hit !== null) return hit
  const fresh = await load()
  if (fresh !== null) await cache.write(key, fresh)
  return fresh
}
