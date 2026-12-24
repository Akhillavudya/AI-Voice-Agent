/**
 * Shared plumbing for the Prisma adapters: the scope helper, the small ports (clock, ids,
 * tokens, unit of work), and the type conversions Prisma cannot do for us.
 *
 * Three conversions matter and all three are places a bug hides:
 *
 *   - **`@db.Time` comes back as a `Date` pinned to 1970-01-01.** `packages/core` wants
 *     `'HH:mm'`, precisely so nobody does epoch arithmetic on a value with no date
 *     (`types.ts`). Converting at the boundary is the whole point of the boundary.
 *   - **`@db.Date` comes back as UTC midnight.** A local date is a label, not an instant;
 *     reading it with `getDate()` shifts it by a day in half the world's timezones.
 *   - **`Decimal` is not a number.** `usage_records.value` and `ai_configs.speaking_rate`
 *     are `Decimal`, and `Number(decimal)` silently works while `decimal + 1` silently
 *     concatenates.
 *
 * And one error mapping: SQLSTATE 23P01 (exclusion violation) becomes core's
 * `SlotConflict`. Core never sees a SQLSTATE, which is what lets `packages/core` be
 * tested with no database at all.
 */

import { randomBytes, randomUUID } from 'node:crypto'
import type { Clock, IdGenerator, TokenGenerator, UnitOfWork } from '@nova/core'
import type { LocalDate, LocalTime } from '@nova/core'
import { isExclusionViolation, isUniqueViolation } from '../errors'
import { withTenant, type ScopeOptions, type TenantClient } from '../tenant'

export interface RepositoryOptions extends ScopeOptions {}

/** Every adapter method runs inside a tenant scope. Re-entrant, so nesting is free. */
export async function scoped<T>(
  businessId: string,
  options: RepositoryOptions,
  fn: (tx: TenantClient) => Promise<T>,
): Promise<T> {
  return withTenant(businessId, fn, options)
}

/* ---------------------------------------------------------------- the ports */

export const prismaClock: Clock = { now: () => new Date() }

/**
 * UUIDs. Most inserts let the database default fire instead; this exists for the few
 * places core wants an id before the row.
 */
export const prismaIds: IdGenerator = { next: () => randomUUID() }

/**
 * Hold tokens: 128 bits, base64url, and deliberately not the row id.
 *
 * DATABASE.md §5.4 — the model receives this string, may repeat it, log it, or
 * hallucinate near-misses of it. None of that may be a database identifier it could
 * enumerate.
 */
export const prismaTokens: TokenGenerator = {
  next: () => randomBytes(16).toString('base64url'),
}

export function prismaUnitOfWork(options: RepositoryOptions = {}): UnitOfWork {
  return {
    async run<T>(businessId: string, fn: () => Promise<T>): Promise<T> {
      return withTenant(businessId, async () => fn(), options)
    },
  }
}

/* ------------------------------------------------------------- conversions */

const TIME_EPOCH = '1970-01-01T'

/** `Date` at 1970-01-01T09:00:00Z → `'09:00'`. */
export function toLocalTime(value: Date): LocalTime {
  return value.toISOString().slice(11, 16) as LocalTime
}

/** `'09:00'` → the `Date` Prisma writes into a `time` column. */
export function fromLocalTime(value: LocalTime): Date {
  return new Date(`${TIME_EPOCH}${value}:00.000Z`)
}

/** `Date` at UTC midnight → `'2026-08-24'`. */
export function toLocalDate(value: Date): LocalDate {
  return value.toISOString().slice(0, 10) as LocalDate
}

export function fromLocalDate(value: LocalDate): Date {
  return new Date(`${value}T00:00:00.000Z`)
}

/** Prisma `Decimal` (or anything with `toString`) → number. */
export function toNumber(value: { toString(): string } | number | null | undefined): number {
  if (value === null || value === undefined) return 0
  return typeof value === 'number' ? value : Number(value.toString())
}

/* ------------------------------------------------------------ error mapping */

/**
 * The `SlotConflict` shape core recognises through `isSlotConflict`.
 *
 * A plain object with a boolean, not a class: core must be able to recognise it without
 * importing anything from here, and `instanceof` across package boundaries is exactly
 * the kind of thing that breaks under a bundler.
 */
export class SlotConflictError extends Error {
  readonly slotConflict = true as const
  override readonly name = 'SlotConflictError'

  constructor(constraint: string) {
    super(`${constraint} rejected the write: that time is already taken`)
  }
}

/**
 * Runs a write, translating the two constraint violations that are *expected outcomes*
 * rather than bugs.
 *
 * `appointments_no_overlap` and `slot_holds_no_overlap` firing is the system working:
 * MASTER-PLAN 4.3 makes the constraint the final arbiter precisely so that a
 * check-then-insert race cannot double-book. Everything else propagates.
 */
export async function mappingConflicts<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error: unknown) {
    if (isExclusionViolation(error)) throw new SlotConflictError('an exclusion constraint')
    // The partial unique index on live holds raises 23505, not 23P01. Same meaning.
    if (isUniqueViolation(error) && String(error).includes('slot_holds')) {
      throw new SlotConflictError('slot_holds_no_overlap')
    }
    throw error
  }
}
