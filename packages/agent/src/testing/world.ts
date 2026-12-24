/**
 * The seeded world the eval harness and mock mode run against.
 *
 * It mirrors `packages/db/prisma/seed.ts` — Luxe Fitness Studio, Guwahati: six services,
 * four staff with deliberately different schedules, a split-shift Saturday, a half-day
 * Sunday, one full-closure holiday and one half-day holiday. That is not decoration: an
 * availability fixture where everyone works the same hours tests nothing, and a golden
 * set built on it would pass on code that cannot handle a real business.
 *
 * The database seed remains the source of truth for the dashboard. This is the same shape
 * in memory, so an eval failure means the agent is wrong rather than the fixture is thin.
 */

import {
  FakeAppointmentRepository,
  FakeAuditRepository,
  FakeBusinessRepository,
  FakeCallRepository,
  FakeConsentRepository,
  FakeCustomerRepository,
  FakeHoldRepository,
  FakeKnowledgeRepository,
  FakeLeadRepository,
  FakePhoneNumberRepository,
  FakeScheduleRepository,
  FakeSpendGuardRepository,
  FakeSubscriptionRepository,
  FakeTranscriptRepository,
  FakeUsageRepository,
  counterIds,
  counterTokens,
  fakeUnitOfWork,
  mutableClock,
  type MutableClock,
} from '@nova/core/testing'
import type {
  BusinessHoursRow,
  HolidayRow,
  KnowledgeRow,
  StaffScheduleRow,
  Weekday,
} from '@nova/core'
import type { AgentDeps, AiConfig, BusinessProfile, ServiceCatalogRow } from '../ports'
import {
  InMemoryAiConfigRepository,
  InMemoryCatalogRepository,
  InMemoryEscalation,
  InMemoryProfileRepository,
  InMemoryToolInvocationRepository,
} from './repositories'

export const BUSINESS_ID = 'biz-luxe-fitness'
export const BUSINESS_SLUG = 'luxe-fitness'
/** The number a caller dials. `phone_numbers.e164` resolves it back to the tenant. */
export const PUBLIC_PHONE = '+913612345678'

/**
 * Monday 24 August 2026, 09:00 in Asia/Kolkata.
 *
 * Fixed so the golden set is deterministic. A Monday morning inside opening hours is the
 * ordinary case; the scenarios that need a closed day, a holiday or an evening reach for
 * one explicitly rather than depending on when the suite happens to run.
 */
export const DEFAULT_NOW = new Date('2026-08-24T09:00:00+05:30')

export interface World {
  readonly deps: AgentDeps
  readonly businessId: string
  readonly clock: MutableClock
  readonly holds: FakeHoldRepository
  readonly appointments: FakeAppointmentRepository
  readonly customers: FakeCustomerRepository
  readonly leads: FakeLeadRepository
  readonly calls: FakeCallRepository
  readonly schedule: FakeScheduleRepository
  readonly knowledge: FakeKnowledgeRepository
  readonly audit: FakeAuditRepository
  readonly toolLog: InMemoryToolInvocationRepository
  readonly escalation: InMemoryEscalation
  readonly profiles: InMemoryProfileRepository
  readonly catalog: InMemoryCatalogRepository
  readonly serviceId: (key: ServiceKey) => string
  readonly staffId: (key: StaffKey) => string
}

export type ServiceKey = 'pt' | 'assessment' | 'yoga' | 'physio' | 'nutrition' | 'trial'
export type StaffKey = 'ritu' | 'abhijit' | 'mitali' | 'nilim'

/* ------------------------------------------------------------------ the seed */

interface ServiceSeed {
  readonly key: ServiceKey
  readonly name: string
  readonly description: string
  readonly priceMinor: number
  readonly durationMin: number
  readonly bufferBeforeMin: number
  readonly bufferAfterMin: number
}

/** Prices are paise: ₹1,200 is 120000 (CLAUDE.md #8). */
const SERVICES: readonly ServiceSeed[] = [
  {
    key: 'pt',
    name: 'Personal Training Session',
    description: 'One-on-one strength and conditioning with a certified trainer.',
    priceMinor: 120_000,
    durationMin: 60,
    bufferBeforeMin: 0,
    bufferAfterMin: 10,
  },
  {
    key: 'assessment',
    name: 'Fitness Assessment',
    description: 'Body composition, mobility screen, and a twelve-week plan.',
    priceMinor: 80_000,
    durationMin: 45,
    bufferBeforeMin: 5,
    bufferAfterMin: 10,
  },
  {
    key: 'yoga',
    name: 'Yoga Class',
    description: 'Hatha and vinyasa, all levels. Mats provided.',
    priceMinor: 45_000,
    durationMin: 60,
    bufferBeforeMin: 0,
    bufferAfterMin: 15,
  },
  {
    key: 'physio',
    name: 'Sports Physiotherapy',
    description: 'Assessment and manual therapy for training-related injuries.',
    priceMinor: 150_000,
    durationMin: 45,
    bufferBeforeMin: 10,
    bufferAfterMin: 10,
  },
  {
    key: 'nutrition',
    name: 'Nutrition Consultation',
    description: 'Diet review and a meal plan built around Assamese home cooking.',
    priceMinor: 90_000,
    durationMin: 30,
    bufferBeforeMin: 0,
    bufferAfterMin: 5,
  },
  {
    key: 'trial',
    name: 'Trial Day Pass',
    description: 'A guided walk-through of the floor plus one class of your choice.',
    priceMinor: 0,
    durationMin: 30,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
  },
]

interface StaffSeed {
  readonly key: StaffKey
  readonly name: string
  readonly services: readonly ServiceKey[]
  /** weekday -> [startHour, endHour]. A missing weekday means "not working". */
  readonly schedule: Readonly<Record<number, readonly [number, number]>>
}

const STAFF: readonly StaffSeed[] = [
  {
    key: 'ritu',
    name: 'Rituparna Saikia',
    services: ['pt', 'assessment', 'trial'],
    schedule: { 1: [6, 14], 2: [6, 14], 3: [6, 14], 4: [6, 14], 5: [6, 14], 6: [7, 12] },
  },
  {
    key: 'abhijit',
    name: 'Abhijit Bora',
    services: ['pt', 'assessment', 'nutrition', 'trial'],
    schedule: { 1: [6, 10], 2: [6, 10], 3: [6, 10], 4: [6, 10], 5: [6, 10], 6: [7, 12] },
  },
  {
    key: 'mitali',
    name: 'Mitali Deka',
    services: ['yoga', 'trial'],
    schedule: { 1: [17, 21], 2: [17, 21], 3: [17, 21], 4: [17, 21], 5: [17, 21], 0: [8, 13] },
  },
  {
    key: 'nilim',
    name: 'Dr. Nilim Choudhury',
    services: ['physio', 'assessment'],
    schedule: { 2: [10, 18], 4: [10, 18], 6: [8, 12] },
  },
]

/** Mon-Fri 06-21, Saturday split 07-12 and 16-21, Sunday half day 08-13. */
const BUSINESS_HOURS: readonly { weekday: Weekday; opens: string; closes: string }[] = [
  { weekday: 1, opens: '06:00', closes: '21:00' },
  { weekday: 2, opens: '06:00', closes: '21:00' },
  { weekday: 3, opens: '06:00', closes: '21:00' },
  { weekday: 4, opens: '06:00', closes: '21:00' },
  { weekday: 5, opens: '06:00', closes: '21:00' },
  { weekday: 6, opens: '07:00', closes: '12:00' },
  { weekday: 6, opens: '16:00', closes: '21:00' },
  { weekday: 0, opens: '08:00', closes: '13:00' },
]

const HOLIDAYS: readonly HolidayRow[] = [
  { date: '2026-10-02', name: 'Gandhi Jayanti', isClosed: true, opensAt: null, closesAt: null },
  { date: '2026-11-08', name: 'Diwali', isClosed: false, opensAt: '09:00', closesAt: '13:00' },
]

const FAQS: readonly { question: string; answer: string }[] = [
  {
    question: 'What are your opening hours?',
    answer:
      'Monday to Friday 6 AM to 9 PM. Saturday 7 AM to 12 noon and 4 PM to 9 PM. Sunday 8 AM to 1 PM.',
  },
  {
    question: 'Where exactly are you located and how do I get there?',
    answer:
      'Second floor, Zoo Road Tiniali, opposite the State Zoo main gate, Guwahati 781024. Parking is available in the basement.',
  },
  {
    question: 'Can I walk in without an appointment?',
    answer:
      'Yoga classes and personal training have to be booked in advance. For the gym floor you can walk in any time we are open.',
  },
  {
    question: 'What is your cancellation policy?',
    answer:
      'Cancel at least four hours before your slot and there is no charge. Later than that, or a no-show, uses up the session.',
  },
  {
    question: 'Do you have women-only hours?',
    answer:
      "Yes — the studio floor is women-only on weekday mornings from 6 AM to 8 AM, and Mitali's Sunday yoga class is women-only.",
  },
  {
    question: 'Is there a joining fee?',
    answer: 'No joining fee and no annual maintenance charge. You pay for what you book.',
  },
  {
    question: 'Do you accept UPI?',
    answer: 'Yes — UPI, all major cards, and cash at the front desk.',
  },
  {
    question: 'Is there a shower and locker room?',
    answer: 'Yes, separate changing rooms with showers and day lockers. Bring your own lock.',
  },
]

const PROFILE: BusinessProfile = {
  businessId: BUSINESS_ID,
  name: 'Luxe Fitness Studio',
  slug: BUSINESS_SLUG,
  industry: 'gym',
  description:
    'Boutique strength, yoga and physiotherapy studio on Zoo Road, Guwahati. Small classes, four trainers, no joining fee.',
  address: '2nd Floor, Zoo Road Tiniali, Guwahati, Assam 781024',
  publicPhone: PUBLIC_PHONE,
  website: 'https://luxefitness.in',
  timeZone: 'Asia/Kolkata',
  currency: 'INR',
  locale: 'en-IN',
  recordingEnabled: false,
}

const AI_CONFIG: AiConfig = {
  businessId: BUSINESS_ID,
  agentName: 'Nova',
  greetingTemplate:
    "Thanks for calling Luxe Fitness Studio — you're speaking with our AI assistant. How can I help?",
  persona: 'friendly',
  language: 'en-IN',
  maxResponseWords: 45,
  allowBooking: true,
  allowCancel: true,
  allowReschedule: true,
  escalationNumber: '+913612345678',
  voicemailMessage:
    'Sorry, nobody is free right now. Leave your name and number after the tone and we will call you back today.',
  customInstructions:
    'Members often ask about women-only hours — weekday mornings 6 to 8 AM. Never quote package prices beyond the ten-session rate; anything larger goes to the manager as a lead.',
}

/* ------------------------------------------------------------------ builder */

export interface WorldOptions {
  readonly now?: Date
  /** Extra services, for the "40 services" prompt-budget test. */
  readonly extraServices?: number
  readonly config?: Partial<AiConfig>
}

export function buildWorld(options: WorldOptions = {}): World {
  const clock = mutableClock(options.now ?? DEFAULT_NOW)

  // Ids are long on purpose. `opaqueId` in the tool schemas requires at least eight
  // characters because a production id is a uuid, and a fixture that mints `appt-1`
  // would pass every test here and fail outbound validation the moment it met a real
  // schema — which is exactly the bug this fixture exists to catch early.
  const holds = new FakeHoldRepository(counterIds('hold-0000'))
  const appointments = new FakeAppointmentRepository(counterIds('appointment-0000'))
  const customers = new FakeCustomerRepository(counterIds('customer-0000'))
  const leads = new FakeLeadRepository(counterIds('lead-0000'))
  const calls = new FakeCallRepository(counterIds('call-0000'))
  const schedule = new FakeScheduleRepository()
  const knowledge = new FakeKnowledgeRepository()
  const audit = new FakeAuditRepository()
  const usage = new FakeUsageRepository()
  const subscriptions = new FakeSubscriptionRepository()
  const spendGuards = new FakeSpendGuardRepository()
  const businesses = new FakeBusinessRepository()
  const profiles = new InMemoryProfileRepository()
  const aiConfigs = new InMemoryAiConfigRepository()
  const catalog = new InMemoryCatalogRepository()
  const toolLog = new InMemoryToolInvocationRepository()
  const escalation = new InMemoryEscalation()

  const serviceIds = new Map<ServiceKey, string>(
    SERVICES.map((service) => [service.key, `service-${service.key}-0001`] as const),
  )
  const staffIds = new Map<StaffKey, string>(
    STAFF.map((member) => [member.key, `staff-${member.key}-0001`] as const),
  )

  businesses.rows.push({
    businessId: BUSINESS_ID,
    name: PROFILE.name,
    timeZone: PROFILE.timeZone,
    currency: PROFILE.currency,
    locale: PROFILE.locale,
    policy: { slotGranularityMin: 15, minNoticeMinutes: 60, maxAdvanceDays: 60 },
  })
  profiles.rows.push(PROFILE)
  aiConfigs.rows.push({ ...AI_CONFIG, ...options.config })

  const serviceRows: ServiceCatalogRow[] = SERVICES.map((service) => ({
    id: serviceIds.get(service.key) as string,
    name: service.name,
    description: service.description,
    durationMin: service.durationMin,
    bufferBeforeMin: service.bufferBeforeMin,
    bufferAfterMin: service.bufferAfterMin,
    priceMinor: service.priceMinor,
    currency: PROFILE.currency,
    isActive: true,
  }))

  // Filler services for the prompt-budget test: a business with forty services must still
  // get an ~800-token prompt, because the catalogue is a tool and not prompt text.
  for (let index = 0; index < (options.extraServices ?? 0); index += 1) {
    serviceRows.push({
      id: `service-extra-${index}-0001`,
      name: `Speciality Class ${index + 1}`,
      description: 'An additional class offered by this business.',
      durationMin: 45,
      bufferBeforeMin: 0,
      bufferAfterMin: 5,
      priceMinor: 50_000,
      currency: PROFILE.currency,
      isActive: true,
    })
  }

  for (const row of serviceRows) catalog.services.push({ ...row, businessId: BUSINESS_ID })

  const staffRows = STAFF.map((member) => ({
    id: staffIds.get(member.key) as string,
    name: member.name,
    isActive: true,
  }))
  for (const row of staffRows) catalog.staff.push({ ...row, businessId: BUSINESS_ID })

  const staffByService: Record<string, typeof staffRows> = {}
  for (const service of SERVICES) {
    const id = serviceIds.get(service.key) as string
    staffByService[id] = STAFF.filter((member) => member.services.includes(service.key)).map(
      (member) => ({ id: staffIds.get(member.key) as string, name: member.name, isActive: true }),
    )
  }
  // Every filler service is teachable by the full-timer, so availability still exists.
  for (const row of serviceRows.filter((service) => service.id.startsWith('service-extra-'))) {
    staffByService[row.id] = [
      { id: staffIds.get('ritu') as string, name: 'Rituparna Saikia', isActive: true },
    ]
  }

  const businessHours: BusinessHoursRow[] = BUSINESS_HOURS.map((row) => ({
    weekday: row.weekday,
    opensAt: row.opens,
    closesAt: row.closes,
    isClosed: false,
  }))

  const staffSchedules: StaffScheduleRow[] = STAFF.flatMap((member) =>
    Object.entries(member.schedule).map(([weekday, hours]): StaffScheduleRow => ({
      staffId: staffIds.get(member.key) as string,
      weekday: Number(weekday) as Weekday,
      startsAt: `${String(hours[0]).padStart(2, '0')}:00`,
      endsAt: `${String(hours[1]).padStart(2, '0')}:00`,
    })),
  )

  schedule.data = {
    services: serviceRows.map((row) => ({
      id: row.id,
      name: row.name,
      durationMin: row.durationMin,
      bufferBeforeMin: row.bufferBeforeMin,
      bufferAfterMin: row.bufferAfterMin,
      priceMinor: row.priceMinor,
      currency: row.currency,
      isActive: row.isActive,
    })),
    staffByService,
    businessHours,
    holidays: [...HOLIDAYS],
    staffSchedules,
    timeOff: [],
    busy: [],
  }
  // Live holds must show up as busy, and the `expires_at > now()` filter with them.
  schedule.holdSource = holds

  knowledge.rows.push(
    ...FAQS.map(
      (faq, index): KnowledgeRow => ({
        id: `kb-${index}`,
        businessId: BUSINESS_ID,
        kind: 'faq',
        question: faq.question,
        answer: faq.answer,
        isActive: true,
      }),
    ),
  )
  knowledge.scorer = contentWordScore

  const transcripts = new FakeTranscriptRepository()
  const phoneNumbers = new FakePhoneNumberRepository()
  phoneNumbers.add({
    businessId: BUSINESS_ID,
    e164: PUBLIC_PHONE,
    provider: 'mock',
    status: 'active',
  })

  const deps: AgentDeps = {
    clock,
    ids: counterIds('id'),
    tokens: counterTokens('hold-token-00000000'),
    unitOfWork: fakeUnitOfWork(),
    businesses,
    schedule,
    holds,
    appointments,
    customers,
    leads,
    calls,
    transcripts,
    phoneNumbers,
    knowledge,
    usage,
    subscriptions,
    spendGuards,
    audit,
    consent: new FakeConsentRepository(),
    profiles,
    aiConfigs,
    catalog,
    toolLog,
    escalation,
  }

  return {
    deps,
    businessId: BUSINESS_ID,
    clock,
    holds,
    appointments,
    customers,
    leads,
    calls,
    schedule,
    knowledge,
    audit,
    toolLog,
    escalation,
    profiles,
    catalog,
    serviceId: (key) => serviceIds.get(key) as string,
    staffId: (key) => staffIds.get(key) as string,
  }
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'at', 'be', 'can', 'do', 'does', 'for', 'from', 'get', 'have', 'how',
  'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'the', 'there', 'to', 'want', 'was', 'we',
  'what', 'when', 'where', 'which', 'who', 'why', 'with', 'you', 'your', 'please', 'just', 'any',
])

/**
 * The relevance score the in-memory knowledge store uses.
 *
 * Production is pgvector with a lexical fallback; this is a stand-in, and its one job is
 * to be *honest about a miss*. Scoring on raw word overlap would give "do you have a
 * swimming pool" a passing score against any entry containing "do", "you" and "have" —
 * and the FAQ-miss scenario, which is one of the four that separate a demo from a
 * product, would pass against an agent that invents answers.
 */
function contentWordScore(query: string, entry: KnowledgeRow): number {
  const haystack = `${entry.question ?? ''} ${entry.answer}`.toLowerCase()
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !STOPWORDS.has(word))

  if (words.length === 0) return 0
  const hits = words.filter((word) => haystack.includes(word.slice(0, 4))).length
  return hits / words.length
}
