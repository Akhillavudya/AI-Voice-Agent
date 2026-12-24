/**
 * Everything `packages/core` needs injected, and nothing it constructs.
 *
 * `CoreDeps` is the bag a service takes. Each service declares the narrow slice it
 * actually uses (`Pick<CoreDeps, 'holds' | 'clock'>`), so a test wires up two fakes
 * instead of twelve, and so the compiler says out loud which parts of the system a
 * given function can reach.
 */

export type {
  Clock,
  IdGenerator,
  TokenGenerator,
  UnitOfWork,
  SlotConflict,
  Page,
  PageRequest,
} from './common'
export { systemClock, fixedClock, isSlotConflict } from './common'

export type {
  AppointmentRepository,
  AppointmentRow,
  AuditEntry,
  AuditRepository,
  BusinessRepository,
  BusinessSettings,
  CallPatch,
  CallRepository,
  CallRow,
  CallState,
  ConsentEntry,
  ConsentMethod,
  ConsentRepository,
  ConsentType,
  CustomerRepository,
  CustomerRow,
  HoldRepository,
  HoldRow,
  KnowledgeKind,
  KnowledgeMatch,
  KnowledgeRepository,
  KnowledgeRow,
  LeadRepository,
  LeadRow,
  LeadStatus,
  NewAppointment,
  NewHold,
  NewLead,
  PhoneNumberRepository,
  PhoneNumberRow,
  ScheduleRepository,
  SpendGuardRepository,
  SpendGuardRow,
  SubscriptionRepository,
  SubscriptionRow,
  TranscriptRepository,
  TranscriptRole,
  TranscriptSegmentRow,
  UsageMetric,
  UsageRepository,
  UsageRow,
} from './repositories'

export { TERMINAL_CALL_STATES } from './repositories'

import type { Clock, IdGenerator, TokenGenerator, UnitOfWork } from './common'
import type {
  AppointmentRepository,
  AuditRepository,
  BusinessRepository,
  CallRepository,
  ConsentRepository,
  CustomerRepository,
  HoldRepository,
  KnowledgeRepository,
  LeadRepository,
  PhoneNumberRepository,
  ScheduleRepository,
  SpendGuardRepository,
  SubscriptionRepository,
  TranscriptRepository,
  UsageRepository,
} from './repositories'

/** The full set. No service takes all of it; the type exists so `Pick` has a source. */
export interface CoreDeps {
  readonly clock: Clock
  readonly ids: IdGenerator
  readonly tokens: TokenGenerator
  readonly unitOfWork: UnitOfWork
  readonly businesses: BusinessRepository
  readonly schedule: ScheduleRepository
  readonly holds: HoldRepository
  readonly appointments: AppointmentRepository
  readonly customers: CustomerRepository
  readonly leads: LeadRepository
  readonly calls: CallRepository
  readonly transcripts: TranscriptRepository
  readonly phoneNumbers: PhoneNumberRepository
  readonly knowledge: KnowledgeRepository
  readonly usage: UsageRepository
  readonly subscriptions: SubscriptionRepository
  readonly spendGuards: SpendGuardRepository
  readonly audit: AuditRepository
  readonly consent: ConsentRepository
}
