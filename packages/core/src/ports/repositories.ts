/**
 * Repository interfaces. This is CLAUDE.md rule 4 made concrete: `packages/core` never
 * constructs a Prisma client, never imports one, and never learns a table name. It
 * declares what it needs; `packages/db` supplies it and `tests/fakes` supplies an
 * in-memory version that behaves the same way.
 *
 * Three conventions hold throughout:
 *
 *   1. **`businessId` is always the first argument.** Not a field on an options object
 *      where it can be forgotten, not implied by ambient state. First argument, every
 *      method, no exceptions — so a call site missing a tenant is a type error rather
 *      than a leak. The one system-scoped method in this file (`deleteExpired`) says so
 *      in its own doc comment and explains why.
 *   2. **A read that finds nothing returns `null`.** It never throws and never returns
 *      a "forbidden" signal. A row belonging to another tenant is indistinguishable
 *      from a row that does not exist, which is what MASTER-PLAN 4.4 requires.
 *   3. **A write that loses a race throws something `isSlotConflict` recognises.** The
 *      adapter maps SQLSTATE 23P01 onto it. Core never sees a SQLSTATE.
 */

import type {
  AppointmentSource,
  AppointmentStatus,
  AvailabilityPolicy,
  BusinessHoursRow,
  BusyRow,
  E164,
  HolidayRow,
  Minor,
  ServiceRow,
  StaffRow,
  StaffScheduleRow,
  StaffTimeOffRow,
} from '../types'
import type { LocalDate } from '../time/timezone'
import type { Page, PageRequest } from './common'

/* -------------------------------------------------------------- businesses */

export interface BusinessSettings {
  readonly businessId: string
  readonly name: string
  /** IANA zone. Every wall-clock calculation in core is relative to this. */
  readonly timeZone: string
  readonly currency: string
  readonly locale: string
  readonly policy: AvailabilityPolicy
}

export interface BusinessRepository {
  findSettings(businessId: string): Promise<BusinessSettings | null>
}

/* ---------------------------------------------------------------- schedule */

/**
 * The loads in MASTER-PLAN 5.3 steps 1-5, one method per step.
 *
 * Kept granular rather than collapsed into a single `loadEverything` because steps 2
 * and 3 are explicitly marked "cached, Redis 60s" and steps 4 and 5 explicitly are not.
 * A single method would force the cache to be all-or-nothing and would make the two
 * hot queries impossible to see in a slow-query log.
 */
export interface ScheduleRepository {
  findService(businessId: string, serviceId: string): Promise<ServiceRow | null>

  /** Active staff linked to the service through `service_staff`. */
  listEligibleStaff(businessId: string, serviceId: string): Promise<StaffRow[]>

  listBusinessHours(businessId: string): Promise<BusinessHoursRow[]>

  listHolidays(businessId: string, from: LocalDate, to: LocalDate): Promise<HolidayRow[]>

  listStaffSchedules(businessId: string, staffIds: readonly string[]): Promise<StaffScheduleRow[]>

  listTimeOff(
    businessId: string,
    staffIds: readonly string[],
    from: Date,
    to: Date,
  ): Promise<StaffTimeOffRow[]>

  /**
   * Active appointments and live holds in one pass — 5.3 steps 4 and 5.
   *
   * The implementation **must** filter holds on `consumed_at IS NULL AND expires_at >
   * now()`. MASTER-PLAN 4.3 is emphatic about why: `now()` cannot appear in the
   * exclusion-constraint predicate because a constraint predicate must be IMMUTABLE, so
   * an expired-but-unswept hold still blocks at the constraint level. This query is
   * what actually frees the slot for the caller on the phone.
   */
  listBusy(
    businessId: string,
    staffIds: readonly string[],
    from: Date,
    to: Date,
    now: Date,
  ): Promise<BusyRow[]>
}

/* ------------------------------------------------------------------- holds */

export interface HoldRow {
  readonly id: string
  readonly businessId: string
  readonly staffId: string
  readonly serviceId: string
  readonly callId: string | null
  readonly token: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly expiresAt: Date
  readonly consumedAt: Date | null
}

export interface NewHold {
  readonly staffId: string
  readonly serviceId: string
  readonly callId: string | null
  readonly token: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly expiresAt: Date
}

export interface HoldRepository {
  /**
   * Inserts one hold. Throws a `SlotConflict` when `slot_holds_no_overlap` fires,
   * which means another caller is already holding that time for that staff member.
   *
   * One at a time rather than a batch, deliberately: `createHolds` needs to keep the
   * two slots that succeeded when the third loses a race, and a batch insert would roll
   * all three back.
   */
  insert(businessId: string, hold: NewHold): Promise<HoldRow>

  /**
   * Reads a hold by token and **locks the row for the rest of the transaction**
   * (`SELECT ... FOR UPDATE`). MASTER-PLAN 5.4 step 4a.
   *
   * Without the lock, two concurrent `book_appointment` calls carrying the same token
   * both read `consumed_at IS NULL`, both proceed, and the appointment exclusion
   * constraint has to be the only thing standing between the caller and a double
   * booking. It would hold — but the second caller would get SLOT_TAKEN for a slot they
   * legitimately held, which reads to them as the system losing their booking.
   *
   * Must be called inside a `UnitOfWork`. Outside one, "for update" locks nothing,
   * because the lock is released the moment the implicit transaction commits.
   */
  findByTokenForUpdate(businessId: string, token: string): Promise<HoldRow | null>

  /** Stamps `consumed_at`. Returns false if another transaction got there first. */
  markConsumed(businessId: string, holdId: string, at: Date): Promise<boolean>

  /**
   * Deletes every live hold for a call, optionally keeping one.
   *
   * Both callers matter. MASTER-PLAN 5.4 step 4d releases the call's *other* holds the
   * moment one is consumed; 4.3 mitigation 1 releases *all* of them when the call ends,
   * so a caller who hangs up mid-booking does not block the calendar for the rest of
   * the TTL.
   */
  deleteForCall(businessId: string, callId: string, exceptHoldId?: string): Promise<number>

  /**
   * The sweeper in MASTER-PLAN 5.4 step 6. Deletes expired unconsumed holds.
   *
   * **The one method here without a leading `businessId`,** because the cron job that
   * calls it every 60 seconds is not acting for a tenant and would otherwise need to
   * enumerate every business on the platform to do a garbage collection pass. Pass a
   * `businessId` to scope it; omit it only from the platform sweeper, which runs under
   * a role that is allowed to see every tenant precisely so it can clean up after them.
   */
  deleteExpired(before: Date, options?: { businessId?: string; limit?: number }): Promise<number>
}

/* ------------------------------------------------------------ appointments */

export interface AppointmentRow {
  readonly id: string
  readonly businessId: string
  readonly customerId: string
  readonly serviceId: string
  readonly staffId: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly status: AppointmentStatus
  readonly source: AppointmentSource
  readonly notes: string | null
  readonly callId: string | null
  readonly cancelledAt: Date | null
  readonly cancellationReason: string | null
}

export interface NewAppointment {
  readonly customerId: string
  readonly serviceId: string
  readonly staffId: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly source: AppointmentSource
  readonly notes?: string | null
  readonly callId?: string | null
}

export interface AppointmentRepository {
  /**
   * Inserts an appointment. Throws a `SlotConflict` on `appointments_no_overlap`.
   *
   * That constraint is the final arbiter of who gets the slot (MASTER-PLAN 4.3). Core
   * does not check for an overlap first: a check-then-insert is a race, and the whole
   * point of the constraint is that the database decides.
   */
  insert(businessId: string, appointment: NewAppointment): Promise<AppointmentRow>

  findById(businessId: string, appointmentId: string): Promise<AppointmentRow | null>

  /** Moves an appointment. Throws a `SlotConflict` exactly as `insert` does. */
  reschedule(
    businessId: string,
    appointmentId: string,
    to: {
      readonly staffId: string
      readonly serviceId: string
      readonly startsAt: Date
      readonly endsAt: Date
    },
  ): Promise<AppointmentRow>

  /** Sets `status = 'cancelled'`, which nulls the generated range and frees the slot. */
  cancel(
    businessId: string,
    appointmentId: string,
    at: Date,
    reason: string | null,
  ): Promise<AppointmentRow>

  listForCustomer(
    businessId: string,
    customerId: string,
    options?: {
      readonly from?: Date
      readonly statuses?: readonly AppointmentStatus[]
    } & PageRequest,
  ): Promise<Page<AppointmentRow>>
}

/* --------------------------------------------------------------- customers */

export interface CustomerRow {
  readonly id: string
  readonly businessId: string
  readonly name: string | null
  readonly phone: E164
  readonly email: string | null
  readonly notes: string | null
  readonly tags: readonly string[]
  readonly consentRecording: boolean
  readonly consentMarketing: boolean
  readonly createdAt: Date
}

export interface CustomerRepository {
  findByPhone(businessId: string, phone: E164): Promise<CustomerRow | null>
  findById(businessId: string, customerId: string): Promise<CustomerRow | null>
  insert(
    businessId: string,
    data: {
      readonly phone: E164
      readonly name?: string | null
      readonly email?: string | null
      readonly notes?: string | null
    },
  ): Promise<CustomerRow>
  update(
    businessId: string,
    customerId: string,
    data: {
      readonly name?: string | null
      readonly email?: string | null
      readonly notes?: string | null
      readonly tags?: readonly string[]
    },
  ): Promise<CustomerRow>
}

/* ------------------------------------------------------------------- leads */

export type LeadStatus = 'new' | 'contacted' | 'qualified' | 'converted' | 'lost'

export interface LeadRow {
  readonly id: string
  readonly businessId: string
  readonly callId: string | null
  readonly customerId: string | null
  readonly name: string
  readonly phone: E164
  readonly email: string | null
  readonly interest: string
  readonly preferredTime: string | null
  readonly source: string
  readonly status: LeadStatus
  readonly notes: string | null
  readonly valueMinor: Minor | null
  readonly createdAt: Date
}

export interface NewLead {
  readonly name: string
  readonly phone: E164
  readonly interest: string
  readonly callId?: string | null
  readonly customerId?: string | null
  readonly email?: string | null
  readonly preferredTime?: string | null
  readonly source?: string
  readonly notes?: string | null
  readonly valueMinor?: Minor | null
}

export interface LeadRepository {
  insert(businessId: string, lead: NewLead): Promise<LeadRow>
  findById(businessId: string, leadId: string): Promise<LeadRow | null>
  /** Most recent first. Used to spot a caller who has already left their number today. */
  findRecentByPhone(businessId: string, phone: E164, since: Date): Promise<LeadRow | null>
  updateStatus(businessId: string, leadId: string, status: LeadStatus): Promise<LeadRow>
  list(
    businessId: string,
    options?: { readonly status?: LeadStatus } & PageRequest,
  ): Promise<Page<LeadRow>>
}

/* ------------------------------------------------------------------- calls */

export type CallState =
  | 'ringing'
  | 'connecting'
  | 'greeting'
  | 'active'
  | 'tool_pending'
  /** Three strikes on the failure ladder. Recoverable; not terminal. MASTER-PLAN 3.3. */
  | 'failing'
  | 'transferring'
  | 'transferred'
  | 'voicemail'
  | 'ended'

/** MASTER-PLAN 3.3: the watchdog only ever closes a call in a non-terminal state. */
export const TERMINAL_CALL_STATES: readonly CallState[] = ['ended', 'transferred', 'voicemail']

export interface CallRow {
  readonly id: string
  readonly businessId: string
  readonly providerCallSid: string
  readonly fromNumber: E164
  readonly toNumber: E164
  readonly customerId: string | null
  readonly startedAt: Date
  readonly answeredAt: Date | null
  readonly endedAt: Date | null
  readonly lastActivityAt: Date | null
  readonly durationSec: number | null
  readonly state: CallState
  readonly endReason: string | null
  readonly primaryIntent: string | null
  readonly intents: readonly string[]
  readonly summary: string | null
  readonly resolvedByAi: boolean
  readonly transferred: boolean
  readonly costMinor: Minor
  readonly tokensIn: number
  readonly tokensOut: number
}

/**
 * The columns a session may change on a call in flight.
 *
 * Written as a `-readonly` mapped type rather than `Partial<Pick<CallRow, ...>>` so that
 * a caller can *build* a patch incrementally — `if (x !== undefined) patch.summary = x` —
 * which is how every call site here works. `CallRow` itself stays deeply readonly.
 */
export type CallPatch = {
  -readonly [
    K in
      | 'customerId'
      | 'answeredAt'
      | 'endedAt'
      | 'lastActivityAt'
      | 'durationSec'
      | 'state'
      | 'endReason'
      | 'primaryIntent'
      | 'summary'
      | 'resolvedByAi'
      | 'transferred'
      | 'costMinor'
      | 'tokensIn'
      | 'tokensOut'
  ]?: CallRow[K]
} & { intents?: readonly string[] }

export interface CallRepository {
  findById(businessId: string, callId: string): Promise<CallRow | null>
  findByProviderSid(businessId: string, providerCallSid: string): Promise<CallRow | null>
  insert(
    businessId: string,
    data: {
      readonly providerCallSid: string
      readonly fromNumber: E164
      readonly toNumber: E164
      readonly startedAt: Date
      readonly customerId?: string | null
    },
  ): Promise<CallRow>
  update(businessId: string, callId: string, data: CallPatch): Promise<CallRow>
  /** Appends without reading first: two intents added concurrently must not clobber. */
  addIntent(businessId: string, callId: string, intent: string): Promise<void>
  /** Minutes billed today, business-local. Feeds the spend guard. */
  sumMinutesSince(businessId: string, since: Date): Promise<number>
  sumCostMinorSince(businessId: string, since: Date): Promise<Minor>
  /**
   * Calls stuck in a non-terminal state with no activity since `staleBefore`.
   * The watchdog in MASTER-PLAN 3.3 reads this every 30 seconds.
   */
  findStale(businessId: string | null, staleBefore: Date, limit: number): Promise<CallRow[]>
}

/* --------------------------------------------------------------- knowledge */

export type KnowledgeKind = 'faq' | 'policy' | 'note'

export interface KnowledgeRow {
  readonly id: string
  readonly businessId: string
  readonly kind: KnowledgeKind
  readonly question: string | null
  readonly answer: string
  readonly isActive: boolean
}

export interface KnowledgeMatch {
  readonly entry: KnowledgeRow
  /** 0-1. Whatever the backing search produces, normalised by the adapter. */
  readonly score: number
}

export interface KnowledgeRepository {
  /**
   * Semantic or lexical search, depending on whether embeddings are configured. The
   * adapter decides; core only needs matches with comparable scores.
   */
  search(businessId: string, query: string, limit: number): Promise<KnowledgeMatch[]>
  list(businessId: string, options?: { readonly kind?: KnowledgeKind }): Promise<KnowledgeRow[]>
}

/* ------------------------------------------------------------------- usage */

export type UsageMetric = 'minutes' | 'calls' | 'appointments' | 'ai_tokens'

export interface UsageRow {
  readonly businessId: string
  /** The first day of the metering period, business-local. */
  readonly periodStart: LocalDate
  readonly metric: UsageMetric
  readonly value: number
}

export interface UsageRepository {
  /**
   * Adds `delta` to the row for `(businessId, periodStart, metric)`, creating it if it
   * does not exist.
   *
   * **Must be a single atomic upsert** — `INSERT ... ON CONFLICT DO UPDATE SET value =
   * usage_records.value + EXCLUDED.value`. Read-modify-write loses increments under
   * concurrency, and this is incremented from every call that ends, which on a busy
   * tenant is several at once.
   */
  increment(
    businessId: string,
    periodStart: LocalDate,
    metric: UsageMetric,
    delta: number,
  ): Promise<UsageRow>
  find(businessId: string, periodStart: LocalDate, metric: UsageMetric): Promise<UsageRow | null>
  listForPeriod(businessId: string, periodStart: LocalDate): Promise<UsageRow[]>
}

export interface SubscriptionRow {
  readonly businessId: string
  readonly plan: string
  readonly status: string
  readonly currentPeriodStart: Date
  readonly currentPeriodEnd: Date
  readonly includedMinutes: number
  readonly minuteOverageMinor: Minor
}

export interface SubscriptionRepository {
  findActive(businessId: string): Promise<SubscriptionRow | null>
}

/* ------------------------------------------------------------- spend guard */

export interface SpendGuardRow {
  readonly businessId: string
  readonly dailyMinuteCap: number
  readonly dailyCostCapMinor: Minor
  readonly isTripped: boolean
  readonly trippedAt: Date | null
  readonly autoReset: boolean
}

export interface SpendGuardRepository {
  find(businessId: string): Promise<SpendGuardRow | null>
  setTripped(businessId: string, isTripped: boolean, at: Date | null): Promise<SpendGuardRow>
}

/* ----------------------------------------------------------- phone numbers */

export interface PhoneNumberRow {
  readonly businessId: string
  readonly e164: E164
  readonly provider: string
  readonly status: 'pending' | 'active' | 'releasing' | 'released'
}

/**
 * `To` → business. The first thing that happens on an inbound call, before anything
 * knows which tenant it is serving.
 *
 * `findByE164` is the one lookup in core with no leading `businessId`, and it cannot
 * have one: resolving the tenant is its entire job. `phone_numbers.e164` is globally
 * unique in the schema (DATABASE.md) precisely so this is unambiguous — two tenants
 * claiming one number would mean answering a call as the wrong business.
 */
export interface PhoneNumberRepository {
  findByE164(e164: E164): Promise<PhoneNumberRow | null>
  listForBusiness(businessId: string): Promise<PhoneNumberRow[]>
}

/* ------------------------------------------------------------- transcripts */

export type TranscriptRole = 'assistant' | 'caller' | 'system' | 'tool'

export interface TranscriptSegmentRow {
  readonly callId: string
  readonly seq: number
  readonly role: TranscriptRole
  readonly text: string
  readonly startedMs: number
  readonly endedMs: number | null
  /** Caller-stopped → first audio out. MASTER-PLAN 3.2. Assistant turns only. */
  readonly turnLatencyMs: number | null
  readonly toolName: string | null
}

export interface TranscriptRepository {
  /**
   * Writes a batch. Called every three seconds by the session, never per delta.
   *
   * **Must upsert on `(call_id, seq)`.** A segment can be rewritten after it is first
   * written: barge-in shortens an assistant turn to what the caller actually heard, and
   * the corrected text has to replace the composed one rather than land beside it.
   */
  append(businessId: string, segments: readonly TranscriptSegmentRow[]): Promise<void>
  listForCall(businessId: string, callId: string): Promise<TranscriptSegmentRow[]>
}

/* -------------------------------------------------------------- audit logs */

export interface AuditEntry {
  /** `'appointment.booked'`, `'appointment.cancelled'`, `'lead.created'`. */
  readonly action: string
  readonly entity: string
  readonly entityId: string | null
  /** NULL when the actor is the AI, which is the usual case on this product. */
  readonly actorUserId?: string | null
  readonly before?: unknown
  readonly after?: unknown
  readonly ip?: string | null
  readonly ua?: string | null
}

/**
 * Append-only (MASTER-PLAN 4.2). There is no update and no delete on this interface,
 * and that absence is the design: an audit trail you can edit is not one.
 */
export interface AuditRepository {
  record(businessId: string, entry: AuditEntry): Promise<void>
}

/* ------------------------------------------------------------------ consent */

export type ConsentType = 'ai_disclosure' | 'recording' | 'data_processing' | 'marketing'
export type ConsentMethod = 'verbal' | 'ivr' | 'web' | 'implied'

export interface ConsentEntry {
  readonly callId?: string | null
  readonly customerId?: string | null
  readonly phone: E164
  readonly type: ConsentType
  /** NULL means asked but not yet answered. */
  readonly granted: boolean | null
  readonly method: ConsentMethod
  readonly noticeTextHash: string
  readonly noticeVersion: string
  readonly occurredAt: Date
}

/** Append-only, like `AuditRepository`. A withdrawal is a new row, never an edit. */
export interface ConsentRepository {
  record(businessId: string, entry: ConsentEntry): Promise<void>
}
