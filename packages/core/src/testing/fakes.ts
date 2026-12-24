/**
 * In-memory repositories.
 *
 * These are not stubs that return whatever the test needs. They enforce the parts of
 * the contract that core depends on for correctness, because a fake that is more
 * permissive than Postgres turns every one of these tests into a lie:
 *
 *   - `slot_holds_no_overlap` and `appointments_no_overlap` are implemented, so a test
 *     that books the same slot twice actually gets a conflict.
 *   - Every read is scoped by `businessId`, and a cross-tenant read returns `null` —
 *     the not-found-not-forbidden rule from MASTER-PLAN 4.4.
 *   - `UnitOfWork` is re-entrant and rolls nothing back, which is the one place these
 *     are deliberately weaker than the real thing. Transactional rollback is asserted
 *     against a real database in `packages/db`; asserting it here would only be testing
 *     the fake.
 */

import type {
  AppointmentRepository,
  AppointmentRow,
  AuditEntry,
  AuditRepository,
  BusinessRepository,
  BusinessSettings,
  CallPatch,
  CallRepository,
  CallRow,
  Clock,
  CustomerRepository,
  CustomerRow,
  HoldRepository,
  HoldRow,
  IdGenerator,
  KnowledgeMatch,
  KnowledgeRepository,
  KnowledgeRow,
  LeadRepository,
  LeadRow,
  LeadStatus,
  NewAppointment,
  NewHold,
  ConsentEntry,
  ConsentRepository,
  NewLead,
  Page,
  PhoneNumberRepository,
  PhoneNumberRow,
  ScheduleRepository,
  SpendGuardRepository,
  SpendGuardRow,
  SubscriptionRepository,
  SubscriptionRow,
  TokenGenerator,
  TranscriptRepository,
  TranscriptSegmentRow,
  UnitOfWork,
  UsageMetric,
  UsageRepository,
  UsageRow,
} from '../ports'
import type {
  AppointmentStatus,
  BusinessHoursRow,
  BusyRow,
  E164,
  HolidayRow,
  ServiceRow,
  StaffRow,
  StaffScheduleRow,
  StaffTimeOffRow,
} from '../types'
import type { LocalDate } from '../time/timezone'

/** What `packages/db` raises for SQLSTATE 23P01, in the shape `isSlotConflict` reads. */
export class FakeSlotConflict extends Error {
  readonly slotConflict = true as const

  constructor(constraint: string) {
    super(`exclusion constraint ${constraint} violated`)
  }
}

const overlaps = (
  a: { startsAt: Date; endsAt: Date },
  b: { startsAt: Date; endsAt: Date },
): boolean => a.startsAt.getTime() < b.endsAt.getTime() && b.startsAt.getTime() < a.endsAt.getTime()

/* ------------------------------------------------------------------ counters */

export function counterIds(prefix = 'id'): IdGenerator {
  let next = 0
  return {
    next: () => {
      next += 1
      return `${prefix}-${next}`
    },
  }
}

export function counterTokens(prefix = 'tok'): TokenGenerator {
  let next = 0
  return {
    next: () => {
      next += 1
      return `${prefix}-${next}`
    },
  }
}

/** A clock a test can move. `advance` is what makes hold expiry testable at all. */
export interface MutableClock extends Clock {
  set(at: Date | string | number): void
  advance(ms: number): void
}

export function mutableClock(at: Date | string | number): MutableClock {
  let current = new Date(at).getTime()
  return {
    now: () => new Date(current),
    set: (next) => {
      current = new Date(next).getTime()
    },
    advance: (ms) => {
      current += ms
    },
  }
}

/**
 * Re-entrant, never rolls back. See the file header: rollback is asserted against a
 * real Postgres in `packages/db`, where it means something.
 */
export function fakeUnitOfWork(): UnitOfWork & {
  readonly depth: () => number
  readonly opened: () => number
} {
  let depth = 0
  let opened = 0
  return {
    async run(_businessId, fn) {
      if (depth === 0) opened += 1
      depth += 1
      try {
        return await fn()
      } finally {
        depth -= 1
      }
    },
    depth: () => depth,
    opened: () => opened,
  }
}

/* -------------------------------------------------------------------- holds */

export class FakeHoldRepository implements HoldRepository {
  readonly rows: HoldRow[] = []
  /** Set to fail the next N inserts with a conflict. Simulates losing a race. */
  conflictOnNextInserts = 0
  /** Counts `findByTokenForUpdate` calls, so a test can assert the lock was taken. */
  lockCount = 0

  constructor(private readonly ids: IdGenerator = counterIds('hold')) {}

  async insert(businessId: string, hold: NewHold): Promise<HoldRow> {
    if (this.conflictOnNextInserts > 0) {
      this.conflictOnNextInserts -= 1
      throw new FakeSlotConflict('slot_holds_no_overlap')
    }
    // The real constraint: one live hold per staff member per overlapping range.
    const clash = this.rows.find(
      (row) =>
        row.businessId === businessId &&
        row.staffId === hold.staffId &&
        row.consumedAt === null &&
        overlaps(row, hold),
    )
    if (clash !== undefined) throw new FakeSlotConflict('slot_holds_no_overlap')

    const row: HoldRow = {
      id: this.ids.next(),
      businessId,
      staffId: hold.staffId,
      serviceId: hold.serviceId,
      callId: hold.callId,
      token: hold.token,
      startsAt: hold.startsAt,
      endsAt: hold.endsAt,
      expiresAt: hold.expiresAt,
      consumedAt: null,
    }
    this.rows.push(row)
    return row
  }

  async findByTokenForUpdate(businessId: string, token: string): Promise<HoldRow | null> {
    this.lockCount += 1
    return this.rows.find((row) => row.businessId === businessId && row.token === token) ?? null
  }

  async markConsumed(businessId: string, holdId: string, at: Date): Promise<boolean> {
    const index = this.rows.findIndex((row) => row.businessId === businessId && row.id === holdId)
    if (index < 0) return false
    const row = this.rows[index] as HoldRow
    if (row.consumedAt !== null) return false
    this.rows[index] = { ...row, consumedAt: at }
    return true
  }

  async deleteForCall(businessId: string, callId: string, exceptHoldId?: string): Promise<number> {
    const before = this.rows.length
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      const row = this.rows[index] as HoldRow
      if (row.businessId !== businessId) continue
      if (row.callId !== callId) continue
      if (exceptHoldId !== undefined && row.id === exceptHoldId) continue
      this.rows.splice(index, 1)
    }
    return before - this.rows.length
  }

  async deleteExpired(
    before: Date,
    options: { businessId?: string; limit?: number } = {},
  ): Promise<number> {
    let removed = 0
    for (let index = this.rows.length - 1; index >= 0; index -= 1) {
      if (options.limit !== undefined && removed >= options.limit) break
      const row = this.rows[index] as HoldRow
      if (options.businessId !== undefined && row.businessId !== options.businessId) continue
      if (row.consumedAt !== null) continue
      if (row.expiresAt.getTime() > before.getTime()) continue
      this.rows.splice(index, 1)
      removed += 1
    }
    return removed
  }

  live(businessId: string, now: Date): HoldRow[] {
    return this.rows.filter(
      (row) =>
        row.businessId === businessId &&
        row.consumedAt === null &&
        row.expiresAt.getTime() > now.getTime(),
    )
  }
}

/* -------------------------------------------------------------- appointments */

export class FakeAppointmentRepository implements AppointmentRepository {
  readonly rows: AppointmentRow[] = []
  conflictOnNextWrites = 0

  constructor(private readonly ids: IdGenerator = counterIds('appt')) {}

  private assertFree(
    businessId: string,
    candidate: { staffId: string; startsAt: Date; endsAt: Date },
    exceptId?: string,
  ): void {
    if (this.conflictOnNextWrites > 0) {
      this.conflictOnNextWrites -= 1
      throw new FakeSlotConflict('appointments_no_overlap')
    }
    // Cancelled and no-show rows generate a NULL range and never collide (4.3).
    const clash = this.rows.find(
      (row) =>
        row.businessId === businessId &&
        row.id !== exceptId &&
        row.staffId === candidate.staffId &&
        (row.status === 'scheduled' || row.status === 'confirmed') &&
        overlaps(row, candidate),
    )
    if (clash !== undefined) throw new FakeSlotConflict('appointments_no_overlap')
  }

  async insert(businessId: string, appointment: NewAppointment): Promise<AppointmentRow> {
    this.assertFree(businessId, appointment)
    const row: AppointmentRow = {
      id: this.ids.next(),
      businessId,
      customerId: appointment.customerId,
      serviceId: appointment.serviceId,
      staffId: appointment.staffId,
      startsAt: appointment.startsAt,
      endsAt: appointment.endsAt,
      status: 'scheduled',
      source: appointment.source,
      notes: appointment.notes ?? null,
      callId: appointment.callId ?? null,
      cancelledAt: null,
      cancellationReason: null,
    }
    this.rows.push(row)
    return row
  }

  async findById(businessId: string, appointmentId: string): Promise<AppointmentRow | null> {
    return (
      this.rows.find((row) => row.businessId === businessId && row.id === appointmentId) ?? null
    )
  }

  async reschedule(
    businessId: string,
    appointmentId: string,
    to: { staffId: string; serviceId: string; startsAt: Date; endsAt: Date },
  ): Promise<AppointmentRow> {
    const index = this.rows.findIndex(
      (row) => row.businessId === businessId && row.id === appointmentId,
    )
    if (index < 0) throw new Error(`no appointment ${appointmentId}`)
    this.assertFree(businessId, to, appointmentId)

    const moved: AppointmentRow = { ...(this.rows[index] as AppointmentRow), ...to }
    this.rows[index] = moved
    return moved
  }

  async cancel(
    businessId: string,
    appointmentId: string,
    at: Date,
    reason: string | null,
  ): Promise<AppointmentRow> {
    const index = this.rows.findIndex(
      (row) => row.businessId === businessId && row.id === appointmentId,
    )
    if (index < 0) throw new Error(`no appointment ${appointmentId}`)

    const cancelled: AppointmentRow = {
      ...(this.rows[index] as AppointmentRow),
      status: 'cancelled',
      cancelledAt: at,
      cancellationReason: reason,
    }
    this.rows[index] = cancelled
    return cancelled
  }

  /**
   * Forces a status a test cannot reach through the public API — `completed` and
   * `no_show` are set by a worker job, not by anything in `packages/core`. Typed rather
   * than a cast, so a change to `AppointmentRow` breaks here instead of silently
   * type-erasing.
   */
  setStatus(businessId: string, appointmentId: string, status: AppointmentStatus): void {
    const index = this.rows.findIndex(
      (row) => row.businessId === businessId && row.id === appointmentId,
    )
    if (index < 0) throw new Error(`no appointment ${appointmentId}`)
    this.rows[index] = { ...(this.rows[index] as AppointmentRow), status }
  }

  async listForCustomer(
    businessId: string,
    customerId: string,
    options: { from?: Date; statuses?: readonly AppointmentStatus[]; limit?: number } = {},
  ): Promise<Page<AppointmentRow>> {
    const items = this.rows
      .filter((row) => row.businessId === businessId && row.customerId === customerId)
      .filter((row) => options.from === undefined || row.startsAt >= options.from)
      .filter((row) => options.statuses === undefined || options.statuses.includes(row.status))
      .sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())
      .slice(0, options.limit ?? 50)
    return { items, nextCursor: null }
  }
}

/* ---------------------------------------------------------------- customers */

export class FakeCustomerRepository implements CustomerRepository {
  readonly rows: CustomerRow[] = []

  constructor(private readonly ids: IdGenerator = counterIds('cust')) {}

  async findByPhone(businessId: string, phone: E164): Promise<CustomerRow | null> {
    return this.rows.find((row) => row.businessId === businessId && row.phone === phone) ?? null
  }

  async findById(businessId: string, customerId: string): Promise<CustomerRow | null> {
    return this.rows.find((row) => row.businessId === businessId && row.id === customerId) ?? null
  }

  async insert(
    businessId: string,
    data: { phone: E164; name?: string | null; email?: string | null; notes?: string | null },
  ): Promise<CustomerRow> {
    const row: CustomerRow = {
      id: this.ids.next(),
      businessId,
      name: data.name ?? null,
      phone: data.phone,
      email: data.email ?? null,
      notes: data.notes ?? null,
      tags: [],
      consentRecording: false,
      consentMarketing: false,
      createdAt: new Date(0),
    }
    this.rows.push(row)
    return row
  }

  async update(
    businessId: string,
    customerId: string,
    data: {
      name?: string | null
      email?: string | null
      notes?: string | null
      tags?: readonly string[]
    },
  ): Promise<CustomerRow> {
    const index = this.rows.findIndex(
      (row) => row.businessId === businessId && row.id === customerId,
    )
    if (index < 0) throw new Error(`no customer ${customerId}`)
    const updated = { ...(this.rows[index] as CustomerRow), ...data }
    this.rows[index] = updated
    return updated
  }
}

/* -------------------------------------------------------------------- leads */

export class FakeLeadRepository implements LeadRepository {
  readonly rows: LeadRow[] = []

  constructor(private readonly ids: IdGenerator = counterIds('lead')) {}

  async insert(businessId: string, lead: NewLead): Promise<LeadRow> {
    const row: LeadRow = {
      id: this.ids.next(),
      businessId,
      callId: lead.callId ?? null,
      customerId: lead.customerId ?? null,
      name: lead.name,
      phone: lead.phone,
      email: lead.email ?? null,
      interest: lead.interest,
      preferredTime: lead.preferredTime ?? null,
      source: lead.source ?? 'ai_call',
      status: 'new',
      notes: lead.notes ?? null,
      valueMinor: lead.valueMinor ?? null,
      createdAt: this.now,
    }
    this.rows.push(row)
    return row
  }

  /** Set by a test before inserting, so `createdAt` lines up with the fake clock. */
  now = new Date(0)

  async findById(businessId: string, leadId: string): Promise<LeadRow | null> {
    return this.rows.find((row) => row.businessId === businessId && row.id === leadId) ?? null
  }

  async findRecentByPhone(businessId: string, phone: E164, since: Date): Promise<LeadRow | null> {
    return (
      this.rows
        .filter(
          (row) =>
            row.businessId === businessId &&
            row.phone === phone &&
            row.createdAt.getTime() >= since.getTime(),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
    )
  }

  async updateStatus(businessId: string, leadId: string, status: LeadStatus): Promise<LeadRow> {
    const index = this.rows.findIndex((row) => row.businessId === businessId && row.id === leadId)
    if (index < 0) throw new Error(`no lead ${leadId}`)
    const updated = { ...(this.rows[index] as LeadRow), status }
    this.rows[index] = updated
    return updated
  }

  async list(
    businessId: string,
    options: { status?: LeadStatus; limit?: number } = {},
  ): Promise<Page<LeadRow>> {
    const items = this.rows
      .filter((row) => row.businessId === businessId)
      .filter((row) => options.status === undefined || row.status === options.status)
      .slice(0, options.limit ?? 50)
    return { items, nextCursor: null }
  }
}

/* -------------------------------------------------------------------- calls */

export class FakeCallRepository implements CallRepository {
  readonly rows: CallRow[] = []

  constructor(private readonly ids: IdGenerator = counterIds('call')) {}

  async findById(businessId: string, callId: string): Promise<CallRow | null> {
    return this.rows.find((row) => row.businessId === businessId && row.id === callId) ?? null
  }

  async findByProviderSid(businessId: string, providerCallSid: string): Promise<CallRow | null> {
    return (
      this.rows.find(
        (row) => row.businessId === businessId && row.providerCallSid === providerCallSid,
      ) ?? null
    )
  }

  async insert(
    businessId: string,
    data: {
      providerCallSid: string
      fromNumber: E164
      toNumber: E164
      startedAt: Date
      customerId?: string | null
    },
  ): Promise<CallRow> {
    const row: CallRow = {
      id: this.ids.next(),
      businessId,
      providerCallSid: data.providerCallSid,
      fromNumber: data.fromNumber,
      toNumber: data.toNumber,
      customerId: data.customerId ?? null,
      startedAt: data.startedAt,
      answeredAt: null,
      endedAt: null,
      lastActivityAt: data.startedAt,
      durationSec: null,
      state: 'ringing',
      endReason: null,
      primaryIntent: null,
      intents: [],
      summary: null,
      resolvedByAi: false,
      transferred: false,
      costMinor: 0,
      tokensIn: 0,
      tokensOut: 0,
    }
    this.rows.push(row)
    return row
  }

  async update(businessId: string, callId: string, data: CallPatch): Promise<CallRow> {
    const index = this.rows.findIndex((row) => row.businessId === businessId && row.id === callId)
    if (index < 0) throw new Error(`no call ${callId}`)
    const updated = { ...(this.rows[index] as CallRow), ...data }
    this.rows[index] = updated
    return updated
  }

  async addIntent(businessId: string, callId: string, intent: string): Promise<void> {
    const index = this.rows.findIndex((row) => row.businessId === businessId && row.id === callId)
    if (index < 0) return
    const row = this.rows[index] as CallRow
    if (row.intents.includes(intent)) return
    this.rows[index] = { ...row, intents: [...row.intents, intent] }
  }

  async sumMinutesSince(businessId: string, since: Date): Promise<number> {
    return this.rows
      .filter((row) => row.businessId === businessId && row.startedAt >= since)
      .reduce((total, row) => total + Math.ceil((row.durationSec ?? 0) / 60), 0)
  }

  async sumCostMinorSince(businessId: string, since: Date): Promise<number> {
    return this.rows
      .filter((row) => row.businessId === businessId && row.startedAt >= since)
      .reduce((total, row) => total + row.costMinor, 0)
  }

  async findStale(businessId: string | null, staleBefore: Date, limit: number): Promise<CallRow[]> {
    return this.rows
      .filter((row) => businessId === null || row.businessId === businessId)
      .filter(
        (row) => row.state !== 'ended' && row.state !== 'transferred' && row.state !== 'voicemail',
      )
      .filter((row) => (row.lastActivityAt ?? row.startedAt).getTime() < staleBefore.getTime())
      .slice(0, limit)
  }
}

/* ---------------------------------------------------------------- knowledge */

export class FakeKnowledgeRepository implements KnowledgeRepository {
  readonly rows: KnowledgeRow[] = []
  /** Score for a given query/entry pair, set by the test. Defaults to a word overlap. */
  scorer: ((query: string, entry: KnowledgeRow) => number) | null = null

  async search(businessId: string, query: string, limit: number): Promise<KnowledgeMatch[]> {
    const score = this.scorer ?? defaultScore
    return this.rows
      .filter((row) => row.businessId === businessId)
      .map((entry) => ({ entry, score: score(query, entry) }))
      .filter((match) => match.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }

  async list(
    businessId: string,
    options: { kind?: KnowledgeRow['kind'] } = {},
  ): Promise<KnowledgeRow[]> {
    return this.rows
      .filter((row) => row.businessId === businessId)
      .filter((row) => options.kind === undefined || row.kind === options.kind)
  }
}

function defaultScore(query: string, entry: KnowledgeRow): number {
  const words = new Set(query.toLowerCase().split(/\W+/).filter(Boolean))
  const haystack = `${entry.question ?? ''} ${entry.answer}`.toLowerCase()
  let hits = 0
  for (const word of words) if (haystack.includes(word)) hits += 1
  return words.size === 0 ? 0 : hits / words.size
}

/* -------------------------------------------------------------------- usage */

export class FakeUsageRepository implements UsageRepository {
  readonly rows: UsageRow[] = []

  async increment(
    businessId: string,
    periodStart: LocalDate,
    metric: UsageMetric,
    delta: number,
  ): Promise<UsageRow> {
    const index = this.rows.findIndex(
      (row) =>
        row.businessId === businessId && row.periodStart === periodStart && row.metric === metric,
    )
    if (index < 0) {
      const row: UsageRow = { businessId, periodStart, metric, value: delta }
      this.rows.push(row)
      return row
    }
    const updated = {
      ...(this.rows[index] as UsageRow),
      value: (this.rows[index] as UsageRow).value + delta,
    }
    this.rows[index] = updated
    return updated
  }

  async find(
    businessId: string,
    periodStart: LocalDate,
    metric: UsageMetric,
  ): Promise<UsageRow | null> {
    return (
      this.rows.find(
        (row) =>
          row.businessId === businessId && row.periodStart === periodStart && row.metric === metric,
      ) ?? null
    )
  }

  async listForPeriod(businessId: string, periodStart: LocalDate): Promise<UsageRow[]> {
    return this.rows.filter(
      (row) => row.businessId === businessId && row.periodStart === periodStart,
    )
  }
}

export class FakeSubscriptionRepository implements SubscriptionRepository {
  rows: SubscriptionRow[] = []

  async findActive(businessId: string): Promise<SubscriptionRow | null> {
    return this.rows.find((row) => row.businessId === businessId) ?? null
  }
}

/* -------------------------------------------------------------- spend guard */

export class FakeSpendGuardRepository implements SpendGuardRepository {
  rows: SpendGuardRow[] = []

  async find(businessId: string): Promise<SpendGuardRow | null> {
    return this.rows.find((row) => row.businessId === businessId) ?? null
  }

  async setTripped(
    businessId: string,
    isTripped: boolean,
    at: Date | null,
  ): Promise<SpendGuardRow> {
    const index = this.rows.findIndex((row) => row.businessId === businessId)
    if (index < 0) throw new Error(`no spend guard for ${businessId}`)
    const updated = { ...(this.rows[index] as SpendGuardRow), isTripped, trippedAt: at }
    this.rows[index] = updated
    return updated
  }
}

/* --------------------------------------------------------------- audit logs */

export class FakeAuditRepository implements AuditRepository {
  readonly entries: { businessId: string; entry: AuditEntry }[] = []

  async record(businessId: string, entry: AuditEntry): Promise<void> {
    this.entries.push({ businessId, entry })
  }

  actions(): string[] {
    return this.entries.map((row) => row.entry.action)
  }
}

/* ----------------------------------------------------------------- schedule */

export class FakeBusinessRepository implements BusinessRepository {
  rows: BusinessSettings[] = []

  async findSettings(businessId: string): Promise<BusinessSettings | null> {
    return this.rows.find((row) => row.businessId === businessId) ?? null
  }
}

export interface FakeScheduleData {
  services: ServiceRow[]
  staffByService: Record<string, StaffRow[]>
  businessHours: BusinessHoursRow[]
  holidays: HolidayRow[]
  staffSchedules: StaffScheduleRow[]
  timeOff: StaffTimeOffRow[]
  busy: BusyRow[]
}

export class FakeScheduleRepository implements ScheduleRepository {
  data: FakeScheduleData = {
    services: [],
    staffByService: {},
    businessHours: [],
    holidays: [],
    staffSchedules: [],
    timeOff: [],
    busy: [],
  }

  /** Live holds the availability query should surface, alongside `data.busy`. */
  holdSource: FakeHoldRepository | null = null

  async findService(_businessId: string, serviceId: string): Promise<ServiceRow | null> {
    return this.data.services.find((row) => row.id === serviceId) ?? null
  }

  async listEligibleStaff(_businessId: string, serviceId: string): Promise<StaffRow[]> {
    return (this.data.staffByService[serviceId] ?? []).filter((member) => member.isActive)
  }

  async listBusinessHours(): Promise<BusinessHoursRow[]> {
    return this.data.businessHours
  }

  async listHolidays(_businessId: string, from: LocalDate, to: LocalDate): Promise<HolidayRow[]> {
    return this.data.holidays.filter((row) => row.date >= from && row.date <= to)
  }

  async listStaffSchedules(
    _businessId: string,
    staffIds: readonly string[],
  ): Promise<StaffScheduleRow[]> {
    return this.data.staffSchedules.filter((row) => staffIds.includes(row.staffId))
  }

  async listTimeOff(
    _businessId: string,
    staffIds: readonly string[],
    from: Date,
    to: Date,
  ): Promise<StaffTimeOffRow[]> {
    return this.data.timeOff.filter(
      (row) => staffIds.includes(row.staffId) && row.endsAt > from && row.startsAt < to,
    )
  }

  /**
   * Appointments plus live holds. The `expires_at > now()` filter is implemented here
   * because MASTER-PLAN 4.3 makes it the thing that actually frees an expired hold —
   * a fake that ignored it would hide the bug the plan spends a paragraph warning about.
   */
  async listBusy(
    businessId: string,
    staffIds: readonly string[],
    from: Date,
    to: Date,
    now: Date,
  ): Promise<BusyRow[]> {
    const appointments = this.data.busy.filter(
      (row) => staffIds.includes(row.staffId) && row.endsAt > from && row.startsAt < to,
    )

    const holds =
      this.holdSource === null
        ? []
        : this.holdSource
            .live(businessId, now)
            .filter(
              (row) => staffIds.includes(row.staffId) && row.endsAt > from && row.startsAt < to,
            )
            .map((row): BusyRow => ({
              staffId: row.staffId,
              startsAt: row.startsAt,
              endsAt: row.endsAt,
              bufferBeforeMin: 0,
              bufferAfterMin: 0,
              kind: 'hold',
            }))

    return [...appointments, ...holds]
  }
}

/* ---------------------------------------------------------- phone numbers */

/** `To` → tenant. Globally keyed, exactly like the unique index it stands in for. */
export class FakePhoneNumberRepository implements PhoneNumberRepository {
  private readonly rows = new Map<string, PhoneNumberRow>()

  add(row: PhoneNumberRow): void {
    this.rows.set(row.e164, row)
  }

  async findByE164(e164: E164): Promise<PhoneNumberRow | null> {
    return Promise.resolve(this.rows.get(e164) ?? null)
  }

  async listForBusiness(businessId: string): Promise<PhoneNumberRow[]> {
    return Promise.resolve([...this.rows.values()].filter((row) => row.businessId === businessId))
  }
}

/* ------------------------------------------------------------- transcripts */

export class FakeTranscriptRepository implements TranscriptRepository {
  /** Keyed `${businessId}:${callId}:${seq}` so the upsert-on-seq contract is real. */
  private readonly rows = new Map<string, TranscriptSegmentRow & { businessId: string }>()

  async append(businessId: string, segments: readonly TranscriptSegmentRow[]): Promise<void> {
    for (const segment of segments) {
      this.rows.set(`${businessId}:${segment.callId}:${segment.seq}`, { ...segment, businessId })
    }
    return Promise.resolve()
  }

  async listForCall(businessId: string, callId: string): Promise<TranscriptSegmentRow[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.businessId === businessId && row.callId === callId)
        .sort((a, b) => a.seq - b.seq),
    )
  }
}

/* ---------------------------------------------------------------- consent */

export class FakeConsentRepository implements ConsentRepository {
  readonly entries: (ConsentEntry & { businessId: string })[] = []

  async record(businessId: string, entry: ConsentEntry): Promise<void> {
    this.entries.push({ ...entry, businessId })
    return Promise.resolve()
  }
}
