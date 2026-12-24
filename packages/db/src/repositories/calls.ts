/**
 * `CallRepository`, `TranscriptRepository`, `ToolInvocationRepository`, and the rest of
 * the call-time writes: knowledge, usage, subscriptions, spend guard, audit, consent.
 *
 * Three of these have contracts that a naive implementation quietly breaks:
 *
 *   - **Transcript `append` upserts on `(call_id, seq)`.** Barge-in rewrites an assistant
 *     turn to what the caller actually heard, and the corrected text has to *replace* the
 *     composed one. An insert would leave the call detail screen showing a sentence
 *     nobody ever heard.
 *   - **Usage `increment` is one atomic upsert.** Read-modify-write loses increments, and
 *     this is written from every call that ends, which on a busy tenant is several at
 *     once.
 *   - **`addIntent` appends without reading first**, for the same reason.
 */

import { Prisma } from '@prisma/client'
import { MAX_CALL_DURATION_MS } from '@nova/core'
import type {
  AuditEntry,
  AuditRepository,
  CallPatch,
  CallRepository,
  CallRow,
  ConsentEntry,
  ConsentRepository,
  E164,
  KnowledgeKind,
  KnowledgeMatch,
  KnowledgeRepository,
  KnowledgeRow,
  LocalDate,
  Minor,
  SpendGuardRepository,
  SpendGuardRow,
  SubscriptionRepository,
  SubscriptionRow,
  TranscriptRepository,
  TranscriptSegmentRow,
  UsageMetric,
  UsageRepository,
  UsageRow,
} from '@nova/core'
import type { ToolInvocationRepository, ToolInvocationRow } from '@nova/agent'
import { fromLocalDate, scoped, toLocalDate, toNumber, type RepositoryOptions } from './common'

const CALL_SELECT = {
  id: true,
  businessId: true,
  providerCallSid: true,
  fromNumber: true,
  toNumber: true,
  customerId: true,
  startedAt: true,
  answeredAt: true,
  endedAt: true,
  lastActivityAt: true,
  durationSec: true,
  state: true,
  endReason: true,
  primaryIntent: true,
  intents: true,
  summary: true,
  resolvedByAi: true,
  transferred: true,
  costMinor: true,
  tokensIn: true,
  tokensOut: true,
} as const

/* ------------------------------------------------------------------- calls */

export interface CallRepositoryOptions extends RepositoryOptions {
  /** Written to `calls.provider`. One process serves one telephony provider. */
  readonly provider: 'mock' | 'exotel' | 'twilio' | 'plivo'
}

export function callRepository(options: CallRepositoryOptions): CallRepository {
  return {
    async findById(businessId: string, callId: string): Promise<CallRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.call.findFirst({ where: { id: callId, businessId }, select: CALL_SELECT }),
      )
    },

    async findByProviderSid(businessId: string, providerCallSid: string): Promise<CallRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.call.findFirst({
          where: { businessId, providerCallSid, provider: options.provider },
          select: CALL_SELECT,
        }),
      )
    },

    async insert(
      businessId: string,
      data: {
        readonly providerCallSid: string
        readonly fromNumber: E164
        readonly toNumber: E164
        readonly startedAt: Date
        readonly customerId?: string | null
      },
    ): Promise<CallRow> {
      return scoped(businessId, options, async (tx) =>
        tx.call.create({
          data: {
            businessId,
            provider: options.provider,
            providerCallSid: data.providerCallSid,
            direction: 'inbound',
            fromNumber: data.fromNumber,
            toNumber: data.toNumber,
            customerId: data.customerId ?? null,
            startedAt: data.startedAt,
            lastActivityAt: data.startedAt,
          },
          select: CALL_SELECT,
        }),
      )
    },

    async update(businessId: string, callId: string, patch: CallPatch): Promise<CallRow> {
      return scoped(businessId, options, async (tx) =>
        tx.call.update({
          where: { id: callId },
          data: {
            ...(patch.customerId === undefined ? {} : { customerId: patch.customerId }),
            ...(patch.answeredAt === undefined ? {} : { answeredAt: patch.answeredAt }),
            ...(patch.endedAt === undefined ? {} : { endedAt: patch.endedAt }),
            ...(patch.lastActivityAt === undefined
              ? {}
              : { lastActivityAt: patch.lastActivityAt }),
            ...(patch.durationSec === undefined ? {} : { durationSec: patch.durationSec }),
            ...(patch.state === undefined ? {} : { state: patch.state }),
            ...(patch.endReason === undefined ? {} : { endReason: patch.endReason }),
            ...(patch.primaryIntent === undefined ? {} : { primaryIntent: patch.primaryIntent }),
            ...(patch.summary === undefined ? {} : { summary: patch.summary }),
            ...(patch.resolvedByAi === undefined ? {} : { resolvedByAi: patch.resolvedByAi }),
            ...(patch.transferred === undefined ? {} : { transferred: patch.transferred }),
            ...(patch.costMinor === undefined ? {} : { costMinor: patch.costMinor }),
            ...(patch.tokensIn === undefined ? {} : { tokensIn: patch.tokensIn }),
            ...(patch.tokensOut === undefined ? {} : { tokensOut: patch.tokensOut }),
            ...(patch.intents === undefined ? {} : { intents: [...patch.intents] }),
          },
          select: CALL_SELECT,
        }),
      )
    },

    /** Array append in SQL: two intents added concurrently must not clobber each other. */
    async addIntent(businessId: string, callId: string, intent: string): Promise<void> {
      await scoped(businessId, options, async (tx) => {
        await tx.$executeRaw`
          UPDATE calls
          SET intents = array_append(intents, ${intent})
          WHERE id = ${callId}::uuid
            AND business_id = ${businessId}::uuid
            AND NOT (${intent} = ANY(intents))
        `
      })
    },

    /**
     * Minutes billed today. Read from `calls`, not from `usage_records`, deliberately —
     * `usage_records` is written when a call *ends*, so during a runaway it reads zero
     * while twenty simultaneous calls burn money (`spend-guard.ts`).
     */
    /**
     * Today's minutes, counting calls that are still running.
     *
     * A call with no `duration_sec` is either in progress or was abandoned by a process
     * that died mid-call, and the two are indistinguishable from here. Either way it can
     * never have burned more than the hard per-call cap, so the elapsed-time estimate is
     * clamped to it — without the clamp one row left open by a crash bills at wall-clock
     * rate until midnight and takes the tenant's phone line down with it.
     */
    async sumMinutesSince(businessId: string, since: Date): Promise<number> {
      const capSeconds = Math.round(MAX_CALL_DURATION_MS / 1000)
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.$queryRaw<{ minutes: number | null }[]>`
          SELECT CEIL(SUM(
            COALESCE(
              duration_sec,
              LEAST(
                GREATEST(0, EXTRACT(EPOCH FROM (now() - started_at))),
                ${capSeconds}::numeric
              )
            )
          ) / 60.0)::int AS minutes
          FROM calls
          WHERE business_id = ${businessId}::uuid AND started_at >= ${since}
        `
        return rows[0]?.minutes ?? 0
      })
    },

    async sumCostMinorSince(businessId: string, since: Date): Promise<Minor> {
      return scoped(businessId, options, async (tx) => {
        const result = await tx.call.aggregate({
          where: { businessId, startedAt: { gte: since } },
          _sum: { costMinor: true },
        })
        return result._sum.costMinor ?? 0
      })
    },

    /**
     * Non-terminal calls with no activity since `staleBefore`.
     *
     * Unscoped when `businessId` is null, for the same reason the hold sweeper is: the
     * watchdog runs platform-wide every 30 seconds and enumerating tenants first would
     * make a garbage-collection pass O(tenants) instead of O(stuck calls).
     */
    async findStale(
      businessId: string | null,
      staleBefore: Date,
      limit: number,
    ): Promise<CallRow[]> {
      if (businessId === null) {
        const { prisma } = await import('../client')
        const rows = await prisma.$queryRaw<{ id: string; business_id: string }[]>`
          SELECT id, business_id FROM calls
          WHERE state NOT IN ('ended','transferred','voicemail')
            AND COALESCE(last_activity_at, started_at) < ${staleBefore}
          ORDER BY started_at ASC
          LIMIT ${limit}
        `
        const out: CallRow[] = []
        for (const row of rows) {
          const call = await scoped(row.business_id, options, async (tx) =>
            tx.call.findFirst({ where: { id: row.id }, select: CALL_SELECT }),
          )
          if (call !== null) out.push(call)
        }
        return out
      }
      return scoped(businessId, options, async (tx) =>
        tx.call.findMany({
          where: {
            businessId,
            state: { notIn: ['ended', 'transferred', 'voicemail'] },
            OR: [
              { lastActivityAt: { lt: staleBefore } },
              { lastActivityAt: null, startedAt: { lt: staleBefore } },
            ],
          },
          select: CALL_SELECT,
          orderBy: { startedAt: 'asc' },
          take: limit,
        }),
      )
    },
  }
}

/* ------------------------------------------------------------- transcripts */

export function transcriptRepository(options: RepositoryOptions = {}): TranscriptRepository {
  return {
    async append(businessId: string, segments: readonly TranscriptSegmentRow[]): Promise<void> {
      if (segments.length === 0) return
      await scoped(businessId, options, async (tx) => {
        // Upsert, not insert. Barge-in rewrites an assistant turn in place; two rows for
        // one turn would show the caller a sentence that was never spoken.
        for (const segment of segments) {
          await tx.transcriptSegment.upsert({
            where: { callId_seq: { callId: segment.callId, seq: segment.seq } },
            create: {
              callId: segment.callId,
              businessId,
              seq: segment.seq,
              role: segment.role,
              text: segment.text,
              startedMs: segment.startedMs,
              endedMs: segment.endedMs,
              turnLatencyMs: segment.turnLatencyMs,
              toolName: segment.toolName,
            },
            update: {
              role: segment.role,
              text: segment.text,
              startedMs: segment.startedMs,
              endedMs: segment.endedMs,
              turnLatencyMs: segment.turnLatencyMs,
              toolName: segment.toolName,
            },
          })
        }
      })
    },

    async listForCall(businessId: string, callId: string): Promise<TranscriptSegmentRow[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.transcriptSegment.findMany({
          where: { businessId, callId },
          orderBy: { seq: 'asc' },
        })
        return rows.map((row) => ({
          callId: row.callId,
          seq: row.seq,
          role: row.role,
          text: row.text,
          startedMs: row.startedMs,
          endedMs: row.endedMs,
          turnLatencyMs: row.turnLatencyMs,
          toolName: row.toolName,
        }))
      })
    },
  }
}

/* --------------------------------------------------------- tool invocations */

export function toolInvocationRepository(
  options: RepositoryOptions = {},
): ToolInvocationRepository {
  const toRow = (row: {
    callId: string
    turnSeq: number
    name: string
    args: Prisma.JsonValue
    result: Prisma.JsonValue | null
    status: 'ok' | 'error' | 'rejected'
    errorCode: string | null
    durationMs: number
    idempotencyKey: string
  }): ToolInvocationRow => ({
    callId: row.callId,
    turnSeq: row.turnSeq,
    name: row.name,
    args: row.args,
    result: row.result,
    status: row.status,
    errorCode: row.errorCode,
    durationMs: row.durationMs,
    idempotencyKey: row.idempotencyKey,
  })

  return {
    /**
     * A row per *attempt*, including the ones rejected before a handler ran.
     *
     * `idempotencyKey` is globally unique in the schema, and a duplicate is not an error
     * here: it means the executor's cache missed and the same call is being logged twice.
     * Swallowing it keeps a retry from turning into a 500 on a live call, and the first
     * row is already the record of what happened.
     */
    async record(businessId: string, row: ToolInvocationRow): Promise<void> {
      await scoped(businessId, options, async (tx) => {
        try {
          await tx.toolInvocation.create({
            data: {
              callId: row.callId,
              businessId,
              turnSeq: row.turnSeq,
              name: row.name,
              args: row.args as Prisma.InputJsonValue,
              result: (row.result ?? Prisma.JsonNull) as Prisma.InputJsonValue,
              status: row.status,
              errorCode: row.errorCode,
              durationMs: row.durationMs,
              idempotencyKey: row.idempotencyKey,
            },
          })
        } catch (error: unknown) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          ) {
            return
          }
          throw error
        }
      })
    },

    async findByIdempotencyKey(
      businessId: string,
      key: string,
    ): Promise<ToolInvocationRow | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.toolInvocation.findFirst({
          where: { businessId, idempotencyKey: key },
        })
        return row === null ? null : toRow(row)
      })
    },

    async listForCall(businessId: string, callId: string): Promise<readonly ToolInvocationRow[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.toolInvocation.findMany({
          where: { businessId, callId },
          orderBy: { turnSeq: 'asc' },
        })
        return rows.map(toRow)
      })
    },
  }
}

/* --------------------------------------------------------------- knowledge */

export function knowledgeRepository(options: RepositoryOptions = {}): KnowledgeRepository {
  return {
    /**
     * Lexical search over `question` and `answer`, scored by trigram similarity.
     *
     * Not vector search yet: `knowledge_entries.embedding` exists and is indexed, but
     * nothing writes embeddings until there is an embedding provider configured. A
     * lexical fallback that returns a comparable 0-1 score is the honest implementation
     * of the port until then, and `searchKnowledge` in core already refuses low scores.
     */
    async search(businessId: string, query: string, limit: number): Promise<KnowledgeMatch[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.$queryRaw<
          {
            id: string
            business_id: string
            kind: KnowledgeKind
            question: string | null
            answer: string
            is_active: boolean
            score: number
          }[]
        >`
          SELECT id, business_id, kind::text AS kind, question, answer, is_active,
                 GREATEST(
                   similarity(COALESCE(question, ''), ${query}),
                   similarity(answer, ${query})
                 ) AS score
          FROM knowledge_entries
          WHERE business_id = ${businessId}::uuid AND is_active = true
          ORDER BY score DESC
          LIMIT ${limit}
        `
        return rows
          .filter((row) => row.score > 0)
          .map((row) => ({
            entry: {
              id: row.id,
              businessId: row.business_id,
              kind: row.kind,
              question: row.question,
              answer: row.answer,
              isActive: row.is_active,
            },
            score: Math.min(1, Math.max(0, toNumber(row.score))),
          }))
      })
    },

    async list(
      businessId: string,
      list: { readonly kind?: KnowledgeKind } = {},
    ): Promise<KnowledgeRow[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.knowledgeEntry.findMany({
          where: {
            businessId,
            isActive: true,
            ...(list.kind === undefined ? {} : { kind: list.kind }),
          },
          select: {
            id: true,
            businessId: true,
            kind: true,
            question: true,
            answer: true,
            isActive: true,
          },
        })
        return rows
      })
    },
  }
}

/* ------------------------------------------------------------------- usage */

export function usageRepository(options: RepositoryOptions = {}): UsageRepository {
  return {
    /**
     * One atomic upsert. `INSERT ... ON CONFLICT DO UPDATE SET value = value + EXCLUDED`.
     *
     * Prisma's `upsert` would do a read then a write, and this is incremented from every
     * call that ends. Read-modify-write loses increments under exactly the concurrency
     * this table exists to measure.
     */
    async increment(
      businessId: string,
      periodStart: LocalDate,
      metric: UsageMetric,
      delta: number,
    ): Promise<UsageRow> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.$queryRaw<{ value: string }[]>`
          INSERT INTO usage_records (business_id, period_start, metric, value)
          VALUES (${businessId}::uuid, ${fromLocalDate(periodStart)}::date,
                  ${metric}::usage_metric, ${delta})
          ON CONFLICT (business_id, period_start, metric)
          DO UPDATE SET value = usage_records.value + EXCLUDED.value
          RETURNING value::text AS value
        `
        return { businessId, periodStart, metric, value: toNumber(rows[0]?.value ?? 0) }
      })
    },

    async find(
      businessId: string,
      periodStart: LocalDate,
      metric: UsageMetric,
    ): Promise<UsageRow | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.usageRecord.findUnique({
          where: {
            businessId_periodStart_metric: {
              businessId,
              periodStart: fromLocalDate(periodStart),
              metric,
            },
          },
        })
        return row === null
          ? null
          : { businessId, periodStart, metric, value: toNumber(row.value) }
      })
    },

    async listForPeriod(businessId: string, periodStart: LocalDate): Promise<UsageRow[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.usageRecord.findMany({
          where: { businessId, periodStart: fromLocalDate(periodStart) },
        })
        return rows.map((row) => ({
          businessId,
          periodStart: toLocalDate(row.periodStart),
          metric: row.metric,
          value: toNumber(row.value),
        }))
      })
    },
  }
}

export function subscriptionRepository(options: RepositoryOptions = {}): SubscriptionRepository {
  return {
    async findActive(businessId: string): Promise<SubscriptionRow | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.subscription.findFirst({
          where: { businessId },
          orderBy: { currentPeriodEnd: 'desc' },
        })
        if (row === null) return null
        return {
          businessId: row.businessId,
          plan: row.plan,
          status: row.status,
          currentPeriodStart: row.currentPeriodStart,
          currentPeriodEnd: row.currentPeriodEnd,
          includedMinutes: row.includedMinutes,
          minuteOverageMinor: row.minuteOverageMinor,
        }
      })
    },
  }
}

export function spendGuardRepository(options: RepositoryOptions = {}): SpendGuardRepository {
  const toRow = (row: {
    businessId: string
    dailyMinuteCap: number
    dailyCostCapMinor: number
    isTripped: boolean
    trippedAt: Date | null
    autoReset: boolean
  }): SpendGuardRow => ({
    businessId: row.businessId,
    dailyMinuteCap: row.dailyMinuteCap,
    dailyCostCapMinor: row.dailyCostCapMinor,
    isTripped: row.isTripped,
    trippedAt: row.trippedAt,
    autoReset: row.autoReset,
  })

  return {
    async find(businessId: string): Promise<SpendGuardRow | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.spendGuard.findUnique({ where: { businessId } })
        return row === null ? null : toRow(row)
      })
    },

    async setTripped(
      businessId: string,
      isTripped: boolean,
      at: Date | null,
    ): Promise<SpendGuardRow> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.spendGuard.update({
          where: { businessId },
          data: { isTripped, trippedAt: at },
        })
        return toRow(row)
      })
    },
  }
}

/* -------------------------------------------------------- audit and consent */

export function auditRepository(options: RepositoryOptions = {}): AuditRepository {
  return {
    async record(businessId: string, entry: AuditEntry): Promise<void> {
      await scoped(businessId, options, async (tx) => {
        await tx.auditLog.create({
          data: {
            businessId,
            actorUserId: entry.actorUserId ?? null,
            action: entry.action,
            entity: entry.entity,
            entityId: entry.entityId,
            before: (entry.before ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            after: (entry.after ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            ip: entry.ip ?? null,
            ua: entry.ua ?? null,
          },
        })
      })
    },
  }
}

/** The `consent_method` values core knows about, mapped onto the database enum. */
const CONSENT_METHODS = {
  verbal: 'voice_verbal',
  ivr: 'voice_ivr',
  web: 'web_form',
  implied: 'implied_inbound',
} as const

export function consentRepository(options: RepositoryOptions = {}): ConsentRepository {
  return {
    async record(businessId: string, entry: ConsentEntry): Promise<void> {
      await scoped(businessId, options, async (tx) => {
        await tx.consentEvent.create({
          data: {
            businessId,
            callId: entry.callId ?? null,
            customerId: entry.customerId ?? null,
            phone: entry.phone,
            type: entry.type,
            granted: entry.granted,
            method: CONSENT_METHODS[entry.method],
            noticeTextHash: entry.noticeTextHash,
            noticeVersion: entry.noticeVersion,
            occurredAt: entry.occurredAt,
          },
        })
      })
    },
  }
}
