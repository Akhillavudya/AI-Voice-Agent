/**
 * The Prisma models that are tenant-owned, and therefore may only be queried inside
 * `withTenant`.
 *
 * This list must mirror the RLS section of
 * prisma/migrations/*_tenancy_and_constraints/migration.sql. It is asserted against
 * the live database in tests/rls-coverage.test.ts, so the two cannot drift apart
 * without something going red.
 *
 * Deliberately absent, each for a stated reason (DATABASE.md §6.1):
 *   User, Account, Session, VerificationToken   identity; reachable only via Membership
 *   Agency                                      scoped by owner_user_id, not business_id
 *   ServiceStaff                                unreachable except through a scoped
 *                                               parent; a trigger asserts both parents
 *                                               belong to the same business
 */

export const TENANT_MODELS = [
  'Business',
  'Membership',
  'BusinessHours',
  'Holiday',
  'Service',
  'Staff',
  'StaffSchedule',
  'StaffTimeOff',
  'Customer',
  'Appointment',
  'SlotHold',
  'Call',
  'TranscriptSegment',
  'ToolInvocation',
  'Lead',
  'KnowledgeEntry',
  'AiConfig',
  'PhoneNumber',
  'Subscription',
  'UsageRecord',
  'SpendGuard',
  'ConsentEvent',
  'AuditLog',
] as const

export type TenantModel = (typeof TENANT_MODELS)[number]

const TENANT_MODEL_SET: ReadonlySet<string> = new Set<string>(TENANT_MODELS)

export function isTenantModel(model: string | undefined): model is TenantModel {
  return model !== undefined && TENANT_MODEL_SET.has(model)
}

/** Table name for each tenant model, for the SQL-level coverage assertion. */
export const TENANT_TABLES: Readonly<Record<TenantModel, string>> = {
  Business: 'businesses',
  Membership: 'memberships',
  BusinessHours: 'business_hours',
  Holiday: 'holidays',
  Service: 'services',
  Staff: 'staff',
  StaffSchedule: 'staff_schedules',
  StaffTimeOff: 'staff_time_off',
  Customer: 'customers',
  Appointment: 'appointments',
  SlotHold: 'slot_holds',
  Call: 'calls',
  TranscriptSegment: 'transcript_segments',
  ToolInvocation: 'tool_invocations',
  Lead: 'leads',
  KnowledgeEntry: 'knowledge_entries',
  AiConfig: 'ai_configs',
  PhoneNumber: 'phone_numbers',
  Subscription: 'subscriptions',
  UsageRecord: 'usage_records',
  SpendGuard: 'spend_guards',
  ConsentEvent: 'consent_events',
  AuditLog: 'audit_logs',
}
