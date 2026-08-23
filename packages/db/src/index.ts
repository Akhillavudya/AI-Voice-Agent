/**
 * @nova/db — Prisma schema, migrations, seed, and the tenant-scoped client.
 *
 * The only supported way to read or write tenant data is:
 *
 *     await withTenant(businessId, async (tx) => tx.appointment.findMany({ ... }))
 *
 * Anything else throws (the guard in tenant.ts) or returns nothing (RLS in the
 * database). See docs/DATABASE.md §6.
 */

export { prisma, createClient } from './client'
export type { NovaPrismaClient } from './client'

export {
  withTenant,
  withUser,
  currentBusinessId,
  hasTenantScope,
  createTenantGuard,
} from './tenant'
export type { TenantClient, ScopeOptions } from './tenant'

export {
  TenantScopeError,
  TenantScopeConflictError,
  InvalidBusinessIdError,
  assertBusinessId,
  isExclusionViolation,
  isUniqueViolation,
  isCheckViolation,
  isNotFound,
  EXCLUSION_VIOLATION,
  UNIQUE_VIOLATION,
  CHECK_VIOLATION,
} from './errors'

export { TENANT_MODELS, TENANT_TABLES, isTenantModel } from './tenant-tables'
export type { TenantModel } from './tenant-tables'

export { Prisma } from '@prisma/client'
export type {
  Agency,
  AiConfig,
  Appointment,
  AppointmentSource,
  AppointmentStatus,
  AuditLog,
  Business,
  BusinessHours,
  BusinessStatus,
  Call,
  CallDirection,
  CallState,
  ConsentEvent,
  ConsentMethod,
  ConsentType,
  Customer,
  Holiday,
  KnowledgeEntry,
  KnowledgeKind,
  Lead,
  LeadStatus,
  Membership,
  MembershipRole,
  AgentPersona,
  PhoneNumber,
  PhoneStatus,
  ProviderKind,
  Service,
  ServiceStaff,
  SlotHold,
  SpendGuard,
  Staff,
  StaffSchedule,
  StaffTimeOff,
  Subscription,
  SubscriptionStatus,
  ToolInvocation,
  ToolStatus,
  TranscriptSegment,
  TranscriptRole,
  UsageMetric,
  UsageRecord,
  User,
} from '@prisma/client'
