/**
 * @nova/core — business logic. Availability, holds, booking, customers, leads, calls,
 * knowledge, usage, spend guard.
 *
 * Hard rules for this package (CLAUDE.md #4):
 *   - No framework imports. No React, no Next, no Fastify.
 *   - No Prisma client construction. Repositories are injected (`./ports`).
 *   - No concrete provider implementations. Interfaces are injected.
 *   - Every function that touches tenant data takes `businessId` first.
 *
 * The only runtime dependency is `zod`, and the only platform API beyond the language
 * is `Intl.DateTimeFormat`. That is what makes `pnpm --filter @nova/core test` finish in
 * under two seconds with no database, and what makes mock mode real.
 */

export const PACKAGE_NAME = '@nova/core' as const

/* ------------------------------------------------------------------- errors */

export {
  AlreadyCancelledError,
  CoreError,
  HoldConsumedError,
  HoldExpiredError,
  HoldMismatchError,
  HoldNotFoundError,
  InvalidInputError,
  InvalidLocalDateError,
  InvalidLocalTimeError,
  InvalidTimeZoneError,
  NotCancellableError,
  NotFoundError,
  ServiceUnavailableError,
  SlotTakenError,
  SpendCapReachedError,
  StaffUnavailableError,
  isCoreError,
} from './errors'
export type { CoreErrorCode } from './errors'

export { attempt, err, fromError, isOk, ok, unwrap } from './result'
export type { Err, Ok, Result } from './result'

/* --------------------------------------------------------------------- time */

export {
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  MINUTES_PER_DAY,
  addLocalDays,
  assertTimeZone,
  clearOffsetCache,
  eachLocalDate,
  formatLocalTime,
  instantToWall,
  localDateOf,
  localDaysBetween,
  offsetAt,
  parseLocalTime,
  wallToInstant,
  wallToInstantMs,
  weekdayOf,
} from './time/timezone'
export type { LocalDate, LocalTime, WallClock, Weekday } from './time/timezone'

export {
  contains,
  durationMs,
  firstEndingAfter,
  intersect,
  intersectAll,
  interval,
  isEmpty,
  mergeOverlapping,
  overlaps,
  sortByStart,
  subtract,
  subtractAll,
} from './time/interval'
export type { Interval } from './time/interval'

/* -------------------------------------------------------------------- types */

export {
  ACTIVE_APPOINTMENT_STATUSES,
  ALLOWED_SLOT_GRANULARITIES,
  DEFAULT_AVAILABILITY_POLICY,
  PART_OF_DAY_BOUNDARIES,
  partOfDayFor,
} from './types'
export type {
  AppointmentSource,
  AppointmentStatus,
  AvailabilityPolicy,
  BusinessHoursRow,
  BusyRow,
  E164,
  HolidayRow,
  Minor,
  PartOfDay,
  ServiceRow,
  StaffRow,
  StaffScheduleRow,
  StaffTimeOffRow,
} from './types'

export { assertE164, isE164, lastDigits } from './phone'

/* -------------------------------------------------------------------- ports */

export * from './ports'

/* ----------------------------------------------------------------- services */

export { DEFAULT_SLOT_LIMIT, MAX_RANGE_DAYS, computeAvailability } from './availability'
export type {
  AvailabilityInput,
  AvailabilityPreference,
  AvailabilityRange,
  AvailabilityResult,
  NoAvailabilityReason,
  Slot,
} from './availability'

export { answerInboundCall } from './answer'
export type { AnswerDecision, AnswerDeps, AnswerInput } from './answer'

export { checkAvailability } from './check-availability'
export type {
  CheckAvailabilityData,
  CheckAvailabilityDeps,
  CheckAvailabilityInput,
  OfferedSlot,
} from './check-availability'

export {
  HOLD_TTL_MS,
  consumeHold,
  consumeHoldAtomically,
  createHolds,
  releaseHoldsForCall,
  sweepExpired,
} from './holds'
export type {
  ConsumeHoldInput,
  CreateHoldsInput,
  CreateHoldsResult,
  HoldableSlot,
  SweepOptions,
} from './holds'

export { bookAppointment, cancelAppointment, rescheduleAppointment } from './booking'
export type {
  BookAppointmentData,
  BookAppointmentInput,
  BookingDeps,
  CancelAppointmentData,
  CancelAppointmentInput,
  RescheduleAppointmentData,
  RescheduleAppointmentInput,
} from './booking'

export { findCustomerByPhone, getCustomerHistory, isKnownCaller, upsertCustomer } from './customers'
export type {
  CustomerDeps,
  CustomerHistory,
  UpsertCustomerData,
  UpsertCustomerInput,
} from './customers'

export { LEAD_DEDUPE_WINDOW_MS, createLead, updateLeadStatus } from './leads'
export type { CreateLeadData, CreateLeadInput, LeadDeps } from './leads'

export {
  CALL_WATCHDOG_IDLE_MS,
  MAX_CALL_DURATION_MS,
  canTransition,
  closeStaleCalls,
  endCall,
  hasExceededDurationCap,
  isTerminal,
  startCall,
  touchCall,
  transitionCall,
} from './calls'
export type { CallDeps, EndCallInput, StartCallInput, WatchdogResult } from './calls'

export {
  DEFAULT_KNOWLEDGE_LIMIT,
  KNOWLEDGE_SCORE_MARGIN,
  MIN_KNOWLEDGE_SCORE,
  listKnowledge,
  searchKnowledge,
} from './knowledge'
export type { KnowledgeAnswer, KnowledgeDeps } from './knowledge'

export {
  billableMinutes,
  estimateOverage,
  periodDayFor,
  periodMonthFor,
  recordAppointmentBooked,
  recordCallUsage,
  totalsForDay,
} from './usage'
export type { OverageEstimate, RecordCallUsageInput, UsageDeps, UsageTotals } from './usage'

export { checkSpendGuard, resetSpendGuard, tripSpendGuard } from './spend-guard'
export type { SpendGuardDeps, SpendGuardVerdict, SpendUsage } from './spend-guard'
