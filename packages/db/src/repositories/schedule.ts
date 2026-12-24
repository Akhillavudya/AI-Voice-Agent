/**
 * `BusinessRepository`, `ScheduleRepository`, `PhoneNumberRepository`, and the agent's
 * profile / config / catalogue reads.
 *
 * Everything the availability algorithm loads is here, one method per step of
 * MASTER-PLAN 5.3 — kept granular rather than collapsed into `loadEverything()` because
 * steps 2 and 3 are cacheable and steps 4 and 5 are not, and because a single fat query
 * is invisible in a slow-query log.
 *
 * `listBusy` is the one with teeth. Its hold filter must be
 * `consumed_at IS NULL AND expires_at > now()`: the exclusion-constraint predicate
 * cannot contain `now()` (a constraint predicate must be IMMUTABLE), so an expired hold
 * that the sweeper has not reached still blocks at the constraint level. This query is
 * what actually frees the slot for the caller on the phone.
 */

import type {
  AiConfig,
  AiConfigRepository,
  BusinessProfile,
  BusinessProfileRepository,
  ServiceCatalogRepository,
  ServiceCatalogRow,
  ServiceSearch,
} from '@nova/agent'
import type {
  BusinessHoursRow,
  BusinessRepository,
  BusinessSettings,
  BusyRow,
  E164,
  HolidayRow,
  LocalDate,
  PhoneNumberRepository,
  PhoneNumberRow,
  ScheduleRepository,
  ServiceRow,
  StaffRow,
  StaffScheduleRow,
  StaffTimeOffRow,
  Weekday,
} from '@nova/core'
import { withTenant } from '../tenant'
import {
  fromLocalDate,
  scoped,
  toLocalDate,
  toLocalTime,
  toNumber,
  type RepositoryOptions,
} from './common'

/* -------------------------------------------------------------- businesses */

export function businessRepository(options: RepositoryOptions = {}): BusinessRepository {
  return {
    async findSettings(businessId: string): Promise<BusinessSettings | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.business.findFirst({
          where: { id: businessId, deletedAt: null },
          select: {
            id: true,
            name: true,
            timezone: true,
            currency: true,
            locale: true,
            aiConfig: {
              select: { slotGranularityMin: true, minNoticeMinutes: true, maxAdvanceDays: true },
            },
          },
        })
        if (row === null) return null
        return {
          businessId: row.id,
          name: row.name,
          timeZone: row.timezone,
          currency: row.currency,
          locale: row.locale,
          policy: {
            slotGranularityMin: row.aiConfig?.slotGranularityMin ?? 15,
            minNoticeMinutes: row.aiConfig?.minNoticeMinutes ?? 60,
            maxAdvanceDays: row.aiConfig?.maxAdvanceDays ?? 60,
          },
        }
      })
    },
  }
}

export function profileRepository(options: RepositoryOptions = {}): BusinessProfileRepository {
  const toProfile = (row: {
    id: string
    name: string
    slug: string
    industry: string
    description: string | null
    address: string | null
    phonePublic: string | null
    website: string | null
    timezone: string
    currency: string
    locale: string
    recordingEnabled: boolean
  }): BusinessProfile => ({
    businessId: row.id,
    name: row.name,
    slug: row.slug,
    industry: row.industry,
    description: row.description,
    address: row.address,
    publicPhone: row.phonePublic,
    website: row.website,
    timeZone: row.timezone,
    currency: row.currency,
    locale: row.locale,
    recordingEnabled: row.recordingEnabled,
  })

  return {
    async find(businessId: string): Promise<BusinessProfile | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.business.findFirst({ where: { id: businessId, deletedAt: null } })
        return row === null ? null : toProfile(row)
      })
    },

    /**
     * Slug → business, for the CLI and the dashboard's own routing.
     *
     * Resolving a slug necessarily happens before a tenant is known, so it cannot run in
     * a tenant scope — and an unscoped read of `businesses` returns nothing, quietly,
     * because of RLS. `resolve_business_slug` is the narrow SECURITY DEFINER exception
     * for exactly this (migration `20260824000000_inbound_routing`): it hands back an id
     * and nothing else. Every column of the row still needs the scope, which is opened
     * immediately below.
     */
    async findBySlug(slug: string): Promise<BusinessProfile | null> {
      const { prisma } = await import('../client')
      const found = await prisma.$queryRaw<{ resolve_business_slug: string | null }[]>`
        SELECT resolve_business_slug(${slug})
      `
      const id = found[0]?.resolve_business_slug ?? undefined
      if (id === undefined || id === null) return null
      return withTenant(
        id,
        async (tx) => {
          const row = await tx.business.findFirst({ where: { id } })
          return row === null ? null : toProfile(row)
        },
        options,
      )
    },
  }
}

export function aiConfigRepository(options: RepositoryOptions = {}): AiConfigRepository {
  return {
    async find(businessId: string): Promise<AiConfig | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.aiConfig.findUnique({ where: { businessId } })
        if (row === null) return null
        return {
          businessId: row.businessId,
          agentName: row.agentName,
          greetingTemplate: row.greetingTemplate,
          persona: row.persona,
          language: row.language,
          maxResponseWords: row.maxResponseWords,
          allowBooking: row.allowBooking,
          allowCancel: row.allowCancel,
          allowReschedule: row.allowReschedule,
          escalationNumber: row.escalationNumber,
          voicemailMessage: row.voicemailMessage,
          customInstructions: row.customInstructions,
        }
      })
    },
  }
}

/**
 * The voice-specific slice of `ai_configs` that the prompt builder has no use for.
 *
 * Kept off `AiConfig` deliberately: `packages/agent` runs in text and has no business
 * knowing which voice or speaking rate a tenant chose, and adding those fields there
 * would mean the eval harness had to invent values for them.
 */
export interface VoiceConfig {
  readonly voiceId: string
  readonly speakingRate: number
  readonly language: string
  readonly escalationNumber: E164 | null
  readonly recordingEnabled: boolean
}

export function voiceConfigRepository(options: RepositoryOptions = {}) {
  return {
    async find(businessId: string): Promise<VoiceConfig | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.aiConfig.findUnique({
          where: { businessId },
          select: {
            voiceId: true,
            speakingRate: true,
            language: true,
            escalationNumber: true,
            business: { select: { recordingEnabled: true } },
          },
        })
        if (row === null) return null
        return {
          voiceId: row.voiceId,
          speakingRate: toNumber(row.speakingRate),
          language: row.language,
          escalationNumber: row.escalationNumber,
          recordingEnabled: row.business.recordingEnabled,
        }
      })
    },
  }
}

/* ----------------------------------------------------------- phone numbers */

export function phoneNumberRepository(options: RepositoryOptions = {}): PhoneNumberRepository {
  return {
    /**
     * The one lookup with no tenant, because resolving the tenant is its job.
     *
     * `phone_numbers` is a tenant table with RLS, so a scoped read cannot find the row
     * before the scope exists and an unscoped one returns zero rows without complaining —
     * which presents as every inbound call being a wrong number.
     * `resolve_inbound_number` is the narrow SECURITY DEFINER exception: one indexed
     * lookup on a globally unique column, four columns out, nothing a caller could not
     * have learned by dialling.
     */
    async findByE164(e164: E164): Promise<PhoneNumberRow | null> {
      const { prisma } = await import('../client')
      const rows = await prisma.$queryRaw<
        { business_id: string; e164: string; provider: string; status: string }[]
      >`
        SELECT business_id, e164, provider, status FROM resolve_inbound_number(${e164})
      `
      const row = rows[0]
      if (row === undefined) return null
      return {
        businessId: row.business_id,
        e164: row.e164,
        provider: row.provider,
        status: row.status as PhoneNumberRow['status'],
      }
    },

    async listForBusiness(businessId: string): Promise<PhoneNumberRow[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.phoneNumber.findMany({ where: { businessId } })
        return rows.map((row) => ({
          businessId: row.businessId,
          e164: row.e164,
          provider: row.provider,
          status: row.status,
        }))
      })
    },
  }
}

/* ------------------------------------------------------------- the catalogue */

const SERVICE_SELECT = {
  id: true,
  name: true,
  description: true,
  durationMin: true,
  bufferBeforeMin: true,
  bufferAfterMin: true,
  priceMinor: true,
  currency: true,
  isActive: true,
} as const

export function catalogRepository(options: RepositoryOptions = {}): ServiceCatalogRepository {
  return {
    async search(
      businessId: string,
      search: { readonly query?: string | undefined; readonly limit: number },
    ): Promise<ServiceSearch> {
      return scoped(businessId, options, async (tx) => {
        const where = {
          businessId,
          deletedAt: null,
          isActive: true,
          ...(search.query === undefined || search.query.trim().length === 0
            ? {}
            : {
                OR: [
                  { name: { contains: search.query, mode: 'insensitive' as const } },
                  { description: { contains: search.query, mode: 'insensitive' as const } },
                ],
              }),
        }
        const [rows, totalCount] = await Promise.all([
          tx.service.findMany({
            where,
            select: SERVICE_SELECT,
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
            take: search.limit,
          }),
          tx.service.count({ where }),
        ])
        return { rows: rows as ServiceCatalogRow[], totalCount }
      })
    },

    async find(businessId: string, serviceId: string): Promise<ServiceCatalogRow | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.service.findFirst({
          where: { id: serviceId, businessId, deletedAt: null },
          select: SERVICE_SELECT,
        })
        return row === null ? null : (row as ServiceCatalogRow)
      })
    },

    async findStaff(businessId: string, staffId: string): Promise<StaffRow | null> {
      return scoped(businessId, options, async (tx) => {
        const row = await tx.staff.findFirst({
          where: { id: staffId, businessId, deletedAt: null },
          select: { id: true, name: true, isActive: true },
        })
        return row
      })
    },
  }
}

/* ---------------------------------------------------------------- schedule */

export function scheduleRepository(options: RepositoryOptions = {}): ScheduleRepository {
  return {
    async findService(businessId: string, serviceId: string): Promise<ServiceRow | null> {
      return scoped(businessId, options, async (tx) =>
        tx.service.findFirst({
          where: { id: serviceId, businessId, deletedAt: null },
          select: {
            id: true,
            name: true,
            durationMin: true,
            bufferBeforeMin: true,
            bufferAfterMin: true,
            priceMinor: true,
            currency: true,
            isActive: true,
          },
        }),
      )
    },

    async listEligibleStaff(businessId: string, serviceId: string): Promise<StaffRow[]> {
      return scoped(businessId, options, async (tx) =>
        tx.staff.findMany({
          where: {
            businessId,
            deletedAt: null,
            isActive: true,
            serviceStaff: { some: { serviceId } },
          },
          select: { id: true, name: true, isActive: true },
          orderBy: { name: 'asc' },
        }),
      )
    },

    async listBusinessHours(businessId: string): Promise<BusinessHoursRow[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.businessHours.findMany({
          where: { businessId },
          orderBy: [{ weekday: 'asc' }, { opensAt: 'asc' }],
        })
        return rows.map((row) => ({
          weekday: row.weekday as Weekday,
          opensAt: toLocalTime(row.opensAt),
          closesAt: toLocalTime(row.closesAt),
          isClosed: row.isClosed,
        }))
      })
    },

    async listHolidays(businessId: string, from: LocalDate, to: LocalDate): Promise<HolidayRow[]> {
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.holiday.findMany({
          where: { businessId, date: { gte: fromLocalDate(from), lte: fromLocalDate(to) } },
          orderBy: { date: 'asc' },
        })
        return rows.map((row) => ({
          date: toLocalDate(row.date),
          name: row.name,
          isClosed: row.isClosed,
          opensAt: row.opensAt === null ? null : toLocalTime(row.opensAt),
          closesAt: row.closesAt === null ? null : toLocalTime(row.closesAt),
        }))
      })
    },

    async listStaffSchedules(
      businessId: string,
      staffIds: readonly string[],
    ): Promise<StaffScheduleRow[]> {
      if (staffIds.length === 0) return []
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.staffSchedule.findMany({
          where: { businessId, staffId: { in: [...staffIds] } },
        })
        return rows.map((row) => ({
          staffId: row.staffId,
          weekday: row.weekday as Weekday,
          startsAt: toLocalTime(row.startsAt),
          endsAt: toLocalTime(row.endsAt),
        }))
      })
    },

    async listTimeOff(
      businessId: string,
      staffIds: readonly string[],
      from: Date,
      to: Date,
    ): Promise<StaffTimeOffRow[]> {
      if (staffIds.length === 0) return []
      return scoped(businessId, options, async (tx) => {
        const rows = await tx.staffTimeOff.findMany({
          where: {
            businessId,
            staffId: { in: [...staffIds] },
            startsAt: { lt: to },
            endsAt: { gt: from },
          },
        })
        return rows.map((row) => ({
          staffId: row.staffId,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
        }))
      })
    },

    async listBusy(
      businessId: string,
      staffIds: readonly string[],
      from: Date,
      to: Date,
      now: Date,
    ): Promise<BusyRow[]> {
      if (staffIds.length === 0) return []
      return scoped(businessId, options, async (tx) => {
        const [appointments, holds] = await Promise.all([
          tx.appointment.findMany({
            where: {
              businessId,
              staffId: { in: [...staffIds] },
              status: { in: ['scheduled', 'confirmed'] },
              startsAt: { lt: to },
              endsAt: { gt: from },
            },
            select: {
              staffId: true,
              startsAt: true,
              endsAt: true,
              service: { select: { bufferBeforeMin: true, bufferAfterMin: true } },
            },
          }),
          tx.slotHold.findMany({
            where: {
              businessId,
              staffId: { in: [...staffIds] },
              // The filter MASTER-PLAN 4.3 requires. Without `expiresAt > now` an
              // abandoned booking blocks the calendar for the rest of its TTL even
              // though the constraint is the only thing still holding it.
              consumedAt: null,
              expiresAt: { gt: now },
              startsAt: { lt: to },
              endsAt: { gt: from },
            },
            select: { staffId: true, startsAt: true, endsAt: true },
          }),
        ])

        return [
          ...appointments.map(
            (row): BusyRow => ({
              staffId: row.staffId,
              startsAt: row.startsAt,
              endsAt: row.endsAt,
              bufferBeforeMin: row.service.bufferBeforeMin,
              bufferAfterMin: row.service.bufferAfterMin,
              kind: 'appointment',
            }),
          ),
          ...holds.map(
            (row): BusyRow => ({
              staffId: row.staffId,
              startsAt: row.startsAt,
              endsAt: row.endsAt,
              bufferBeforeMin: 0,
              bufferAfterMin: 0,
              kind: 'hold',
            }),
          ),
        ]
      })
    },
  }
}
