/**
 * Seed: "Luxe Fitness Studio", Guwahati, Asia/Kolkata.
 *
 * A demo tenant dense enough that every screen in the dashboard has something real to
 * render and every Phase 2 availability edge case has data to hit: a split-shift
 * Saturday, a half-day Sunday, a full-closure holiday and a half-day holiday, four
 * staff with genuinely different schedules and different service coverage, past and
 * future appointments, and calls with transcripts and tool traces attached.
 *
 * Three properties this script is built around:
 *
 *   1. Deterministic. Fixed UUIDs and a seeded PRNG, so a re-run produces the same
 *      database and a test can hard-code an id. Nothing here uses Math.random.
 *   2. Re-runnable. It deletes the demo business by its fixed id and rebuilds. That is
 *      also why it seeds no consent_events: those are append-only with ON DELETE
 *      RESTRICT against businesses, by design, and a tenant carrying them can never be
 *      reset. Phase 4 writes them from the call path, where that permanence is the point.
 *   3. Runs as the application role, under RLS, inside withTenant. If the tenant scoping
 *      were broken, seeding would fail rather than quietly succeed.
 *
 * Local-time arithmetic here uses a fixed +05:30 offset. That is exact *only* because
 * Asia/Kolkata has no DST. Availability logic in packages/core does real IANA
 * conversion; do not copy `ist()` into it.
 */

import '../src/env-first'

import { hashSync } from 'bcryptjs'
import { prisma, withTenant } from '../src/index'
import type { TenantClient } from '../src/index'
import type { Prisma } from '@prisma/client'

/* ------------------------------------------------------------- fixed identity */

const BUSINESS_ID = 'b1000000-0000-4000-8000-000000000001'
const OWNER_USER_ID = 'a1000000-0000-4000-8000-000000000001'
const MANAGER_USER_ID = 'a1000000-0000-4000-8000-000000000002'
const STAFF_USER_ID = 'a1000000-0000-4000-8000-000000000003'

/**
 * The demo login for all three seeded users. Hashed here rather than pasted as a
 * literal so the seed cannot drift out of sync with the cost factor auth actually uses,
 * and so nobody has to trust that a hash in source really is the password beside it.
 */
const DEMO_PASSWORD = 'nova-demo-1234'
const DEMO_PASSWORD_HASH = hashSync(DEMO_PASSWORD, 10)

const TODAY = new Date()

/* ----------------------------------------------------------------- utilities */

/** mulberry32. Small, fast, and — the only property that matters here — seeded. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rng = makeRng(20260823)

function pick<T>(items: readonly T[]): T {
  const item = items[Math.floor(rng() * items.length)]
  if (item === undefined) throw new Error('pick() from an empty array')
  return item
}

function int(minInclusive: number, maxInclusive: number): number {
  return minInclusive + Math.floor(rng() * (maxInclusive - minInclusive + 1))
}

/** A UTC instant from an Asia/Kolkata wall-clock time. See the header note on DST. */
function ist(year: number, month: number, day: number, hour = 0, minute = 0): Date {
  return new Date(Date.UTC(year, month - 1, day, hour - 5, minute - 30))
}

/** A `time` column value. Prisma renders the UTC time-of-day, so build it in UTC. */
function time(hour: number, minute = 0): Date {
  return new Date(Date.UTC(1970, 0, 1, hour, minute))
}

function dateOnly(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day))
}

function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 86_400_000)
}

function addMinutes(from: Date, minutes: number): Date {
  return new Date(from.getTime() + minutes * 60_000)
}

/** Local (IST) calendar parts of a UTC instant. */
function istParts(at: Date): { year: number; month: number; day: number; weekday: number } {
  const shifted = new Date(at.getTime() + 5.5 * 3_600_000)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  }
}

/* -------------------------------------------------------------- demo content */

const FIRST_NAMES = [
  'Ananya',
  'Rahul',
  'Priya',
  'Arjun',
  'Meghna',
  'Bhaskar',
  'Nabanita',
  'Rituraj',
  'Sneha',
  'Dipankar',
  'Kavya',
  'Pranab',
  'Ishita',
  'Jyotishman',
  'Trisha',
  'Manash',
  'Rupam',
  'Barsha',
  'Hiren',
  'Deepshikha',
]

const LAST_NAMES = [
  'Barua',
  'Das',
  'Sharma',
  'Hazarika',
  'Bora',
  'Kalita',
  'Goswami',
  'Saikia',
  'Deka',
  'Choudhury',
  'Bhattacharya',
  'Nath',
  'Phukan',
  'Medhi',
]

const GUWAHATI_AREAS = [
  'Zoo Road',
  'Beltola',
  'Six Mile',
  'Ganeshguri',
  'Chandmari',
  'Silpukhuri',
  'Uzan Bazar',
  'Dispur',
  'Hatigaon',
  'Maligaon',
]

interface ServiceSeed {
  readonly key: string
  readonly name: string
  readonly description: string
  readonly priceMinor: number
  readonly durationMin: number
  readonly bufferBeforeMin: number
  readonly bufferAfterMin: number
}

/** Six services. Prices are paise: ₹1,200 is 120000. */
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
  readonly key: string
  readonly name: string
  readonly email: string
  readonly phone: string
  readonly color: string
  readonly services: readonly string[]
  /** weekday → [startHour, endHour]. Absent weekday means "not working". */
  readonly schedule: Readonly<Record<number, readonly [number, number]>>
}

/**
 * Four staff, deliberately different: a full-timer, an early-morning-only trainer, a
 * weekday-evenings-plus-Sunday yoga instructor, and a physio who works three days.
 * Availability that is the same for everyone tests nothing.
 */
const STAFF: readonly StaffSeed[] = [
  {
    key: 'ritu',
    name: 'Rituparna Saikia',
    email: 'rituparna@luxefitness.in',
    phone: '+919435010101',
    color: '#6366f1',
    services: ['pt', 'assessment', 'trial'],
    schedule: { 1: [6, 14], 2: [6, 14], 3: [6, 14], 4: [6, 14], 5: [6, 14], 6: [7, 12] },
  },
  {
    key: 'abhijit',
    name: 'Abhijit Bora',
    email: 'abhijit@luxefitness.in',
    phone: '+919435010102',
    color: '#f59e0b',
    services: ['pt', 'assessment', 'nutrition', 'trial'],
    schedule: { 1: [6, 10], 2: [6, 10], 3: [6, 10], 4: [6, 10], 5: [6, 10], 6: [7, 12] },
  },
  {
    key: 'mitali',
    name: 'Mitali Deka',
    email: 'mitali@luxefitness.in',
    phone: '+919435010103',
    color: '#10b981',
    services: ['yoga', 'trial'],
    schedule: { 1: [17, 21], 2: [17, 21], 3: [17, 21], 4: [17, 21], 5: [17, 21], 0: [8, 13] },
  },
  {
    key: 'nilim',
    name: 'Dr. Nilim Choudhury',
    email: 'nilim@luxefitness.in',
    phone: '+919435010104',
    color: '#ef4444',
    services: ['physio', 'assessment'],
    schedule: { 2: [10, 18], 4: [10, 18], 6: [8, 12] },
  },
]

/**
 * Business hours. Weekday 0 = Sunday.
 *   Mon–Fri  06:00–21:00
 *   Saturday 07:00–12:00 and 16:00–21:00   — a split shift, two rows, one weekday
 *   Sunday   08:00–13:00                   — the half day
 */
const BUSINESS_HOURS: readonly {
  weekday: number
  opens: [number, number]
  closes: [number, number]
}[] = [
  { weekday: 1, opens: [6, 0], closes: [21, 0] },
  { weekday: 2, opens: [6, 0], closes: [21, 0] },
  { weekday: 3, opens: [6, 0], closes: [21, 0] },
  { weekday: 4, opens: [6, 0], closes: [21, 0] },
  { weekday: 5, opens: [6, 0], closes: [21, 0] },
  { weekday: 6, opens: [7, 0], closes: [12, 0] },
  { weekday: 6, opens: [16, 0], closes: [21, 0] },
  { weekday: 0, opens: [8, 0], closes: [13, 0] },
]

const FAQS: readonly { question: string; answer: string }[] = [
  {
    question: 'What are your opening hours?',
    answer:
      'Monday to Friday 6 AM to 9 PM. Saturday 7 AM to 12 noon and 4 PM to 9 PM. ' +
      'Sunday 8 AM to 1 PM.',
  },
  {
    question: 'Where exactly are you located?',
    answer:
      'Second floor, Zoo Road Tiniali, opposite the State Zoo main gate, Guwahati 781024. ' +
      'Parking is available in the basement.',
  },
  {
    question: 'Do you offer a trial session?',
    answer:
      'Yes — a free Trial Day Pass that includes a guided walk-through of the floor and ' +
      'one class of your choice. It has to be booked in advance.',
  },
  {
    question: 'How much does personal training cost?',
    answer:
      'A one-on-one personal training session is ₹1,200. Packages of ten sessions are ' +
      '₹10,000, which works out to ₹1,000 per session.',
  },
  {
    question: 'Do I need to book yoga classes in advance?',
    answer:
      'Yes. Yoga classes cap at fourteen people, and evening slots usually fill by ' +
      'the afternoon.',
  },
  {
    question: 'What is your cancellation policy?',
    answer:
      'Cancel at least four hours before your slot and there is no charge. Later than ' +
      'that, or a no-show, uses up the session.',
  },
  {
    question: 'Do you have women-only hours?',
    answer:
      'Yes — the studio floor is women-only on weekday mornings from 6 AM to 8 AM, and ' +
      "Mitali's Sunday yoga class is women-only.",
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
    question: 'Can I freeze my membership?',
    answer:
      'Membership can be frozen once per year for up to thirty days, with a written ' +
      'request at the front desk.',
  },
  {
    question: 'Do you have a physiotherapist on site?',
    answer:
      'Dr. Nilim Choudhury takes sports physiotherapy appointments on Tuesday and ' +
      'Thursday from 10 AM to 6 PM, and Saturday morning.',
  },
  {
    question: 'Is there a shower and locker room?',
    answer: 'Yes, separate changing rooms with showers and day lockers. Bring your own lock.',
  },
]

const LEAD_INTERESTS = [
  'Personal training package',
  'Yoga class membership',
  'Corporate wellness tie-up',
  'Physiotherapy for a knee injury',
  'Weight-loss programme',
  'Trial day pass',
  'Nutrition consultation',
  'Post-natal fitness',
]

/* ---------------------------------------------------------------- transcripts */

interface CallScript {
  readonly intent: string
  readonly summary: string
  readonly sentiment: 'positive' | 'neutral' | 'negative'
  readonly resolvedByAi: boolean
  readonly transferred: boolean
  readonly turns: readonly {
    readonly role: 'assistant' | 'caller' | 'tool'
    readonly text: string
    readonly toolName?: string
  }[]
  readonly tools: readonly {
    readonly name: string
    readonly args: Prisma.InputJsonValue
    readonly result: Prisma.InputJsonValue
    readonly status: 'ok' | 'error' | 'rejected'
    readonly errorCode?: string
  }[]
}

/**
 * Five call scripts, cycled across 25 calls. They are real conversations rather than
 * lorem ipsum because the call-detail screen is one of the two screens that sell the
 * product (MASTER-PLAN §7.3), and a screen full of placeholder text cannot be judged.
 */
const CALL_SCRIPTS: readonly CallScript[] = [
  {
    intent: 'book_appointment',
    summary:
      'Caller booked a personal training session with Rituparna for Thursday 7 AM. ' +
      'New customer, phone captured.',
    sentiment: 'positive',
    resolvedByAi: true,
    transferred: false,
    turns: [
      {
        role: 'assistant',
        text:
          "Thanks for calling Luxe Fitness Studio — you're speaking with our AI " +
          'assistant. How can I help?',
      },
      { role: 'caller', text: 'Hi, I want to book a personal training session.' },
      {
        role: 'assistant',
        text: 'Happy to help. Any day and time that suits you best?',
      },
      { role: 'caller', text: 'Thursday morning if possible, early.' },
      { role: 'tool', text: 'check_availability', toolName: 'check_availability' },
      {
        role: 'assistant',
        text: 'I have 6:30, 7:00 or 8:15 on Thursday morning with Rituparna. Which works?',
      },
      { role: 'caller', text: 'Seven is good.' },
      { role: 'assistant', text: 'Great. Can I take your name and number?' },
      {
        role: 'caller',
        text: 'Ananya Barua, nine four three five, double zero, one two three four.',
      },
      {
        role: 'assistant',
        text:
          'So that is a personal training session, Thursday at 7 AM with Rituparna, ' +
          'for Ananya Barua. Shall I confirm it?',
      },
      { role: 'caller', text: 'Yes please.' },
      { role: 'tool', text: 'book_appointment', toolName: 'book_appointment' },
      {
        role: 'assistant',
        text: "You're booked. You'll get a confirmation by SMS. Anything else?",
      },
      { role: 'caller', text: 'No, thank you.' },
    ],
    tools: [
      {
        name: 'check_availability',
        args: { service: 'Personal Training Session', date_hint: 'thursday morning' },
        result: {
          ok: true,
          data: {
            slots: [
              { hold_token: 'redacted', starts_at: '06:30', staff_name: 'Rituparna Saikia' },
              { hold_token: 'redacted', starts_at: '07:00', staff_name: 'Rituparna Saikia' },
              { hold_token: 'redacted', starts_at: '08:15', staff_name: 'Rituparna Saikia' },
            ],
          },
        },
        status: 'ok',
      },
      {
        name: 'book_appointment',
        args: {
          hold_token: 'redacted',
          customer_name: 'Ananya Barua',
          customer_phone: '+919435001234',
          confirmed_by_caller: true,
        },
        result: { ok: true, data: { appointment_id: 'redacted', starts_at: '07:00' } },
        status: 'ok',
      },
    ],
  },
  {
    intent: 'ask_hours',
    summary: 'Caller asked about Sunday hours and the free trial pass. No booking made.',
    sentiment: 'neutral',
    resolvedByAi: true,
    transferred: false,
    turns: [
      {
        role: 'assistant',
        text:
          "Thanks for calling Luxe Fitness Studio — you're speaking with our AI " +
          'assistant. How can I help?',
      },
      { role: 'caller', text: 'Are you open on Sunday?' },
      { role: 'tool', text: 'get_business_info', toolName: 'get_business_info' },
      {
        role: 'assistant',
        text: 'We are, 8 AM to 1 PM on Sundays. Mitali runs a yoga class in that window.',
      },
      { role: 'caller', text: 'And is there a trial thing? My friend mentioned it.' },
      { role: 'tool', text: 'search_knowledge', toolName: 'search_knowledge' },
      {
        role: 'assistant',
        text:
          'Yes — a free Trial Day Pass with a floor walk-through and one class. It does ' +
          'need booking in advance. Would you like me to check Sunday?',
      },
      { role: 'caller', text: 'Let me check with my friend and call back.' },
      { role: 'assistant', text: "Of course. We're here — talk soon." },
    ],
    tools: [
      {
        name: 'get_business_info',
        args: { fields: ['hours'] },
        result: { ok: true, data: { sunday: '08:00-13:00' } },
        status: 'ok',
      },
      {
        name: 'search_knowledge',
        args: { query: 'trial pass' },
        result: { ok: true, data: { matches: 1, top: 'Do you offer a trial session?' } },
        status: 'ok',
      },
    ],
  },
  {
    intent: 'reschedule',
    summary:
      'Existing customer moved a Tuesday physiotherapy appointment to Thursday. ' +
      'First slot offered was already taken.',
    sentiment: 'neutral',
    resolvedByAi: true,
    transferred: false,
    turns: [
      {
        role: 'assistant',
        text:
          "Thanks for calling Luxe Fitness Studio — you're speaking with our AI " +
          'assistant. How can I help?',
      },
      { role: 'caller', text: 'I need to move my physio appointment.' },
      { role: 'tool', text: 'find_appointment', toolName: 'find_appointment' },
      {
        role: 'assistant',
        text: 'I have you down for Tuesday at 11 AM with Dr. Nilim. What day suits instead?',
      },
      { role: 'caller', text: 'Thursday, same time if you have it.' },
      { role: 'tool', text: 'check_availability', toolName: 'check_availability' },
      { role: 'tool', text: 'reschedule_appointment', toolName: 'reschedule_appointment' },
      {
        role: 'assistant',
        text:
          'Sorry — that one went just as I tried it. I have 11:45 or 2 PM on Thursday. ' +
          'Either of those?',
      },
      { role: 'caller', text: 'Eleven forty-five.' },
      { role: 'tool', text: 'reschedule_appointment', toolName: 'reschedule_appointment' },
      { role: 'assistant', text: "Moved to Thursday 11:45 with Dr. Nilim. You're all set." },
    ],
    tools: [
      {
        name: 'find_appointment',
        args: { phone: '+919435002222' },
        result: {
          ok: true,
          data: {
            appointment_id: 'redacted',
            starts_at: 'Tue 11:00',
            staff: 'Dr. Nilim Choudhury',
          },
        },
        status: 'ok',
      },
      {
        name: 'check_availability',
        args: { service: 'Sports Physiotherapy', date_hint: 'thursday' },
        result: { ok: true, data: { slots: [{ starts_at: '11:00' }, { starts_at: '11:45' }] } },
        status: 'ok',
      },
      {
        name: 'reschedule_appointment',
        args: { appointment_id: 'redacted', hold_token: 'redacted', confirmed_by_caller: true },
        result: {
          ok: false,
          code: 'SLOT_TAKEN',
          message: 'That time was just booked.',
          retryable: false,
        },
        status: 'error',
        errorCode: 'SLOT_TAKEN',
      },
      {
        name: 'reschedule_appointment',
        args: { appointment_id: 'redacted', hold_token: 'redacted', confirmed_by_caller: true },
        result: { ok: true, data: { starts_at: 'Thu 11:45' } },
        status: 'ok',
      },
    ],
  },
  {
    intent: 'lead_capture',
    summary:
      'Corporate wellness enquiry from an IT firm in Ganeshguri. Out of scope for the ' +
      'agent; details captured as a lead.',
    sentiment: 'positive',
    resolvedByAi: false,
    transferred: false,
    turns: [
      {
        role: 'assistant',
        text:
          "Thanks for calling Luxe Fitness Studio — you're speaking with our AI " +
          'assistant. How can I help?',
      },
      {
        role: 'caller',
        text: 'I am calling from an IT company. We want a corporate package for forty staff.',
      },
      {
        role: 'assistant',
        text:
          "That's something the studio manager handles directly. Can I take your details " +
          'and have her call you back?',
      },
      { role: 'caller', text: 'Yes — Bhaskar Nath, and the number I am calling from is fine.' },
      { role: 'tool', text: 'capture_lead', toolName: 'capture_lead' },
      {
        role: 'assistant',
        text: "Noted. She'll call you back tomorrow morning. Thanks for calling.",
      },
    ],
    tools: [
      {
        name: 'capture_lead',
        args: {
          name: 'Bhaskar Nath',
          interest: 'Corporate wellness tie-up',
          notes: 'IT firm, Ganeshguri, ~40 staff',
        },
        result: { ok: true, data: { lead_id: 'redacted' } },
        status: 'ok',
      },
    ],
  },
  {
    intent: 'transfer',
    summary:
      'Caller disputed a charge on a personal training package. Transferred to the ' +
      'front desk on request.',
    sentiment: 'negative',
    resolvedByAi: false,
    transferred: true,
    turns: [
      {
        role: 'assistant',
        text:
          "Thanks for calling Luxe Fitness Studio — you're speaking with our AI " +
          'assistant. How can I help?',
      },
      { role: 'caller', text: 'I was charged twice for my ten-session package.' },
      {
        role: 'assistant',
        text:
          "I'm sorry about that — billing is not something I can look into. Let me put " +
          'you through to the front desk.',
      },
      { role: 'caller', text: 'Please do.' },
      { role: 'tool', text: 'transfer_to_human', toolName: 'transfer_to_human' },
      { role: 'assistant', text: 'Connecting you now. One moment.' },
    ],
    tools: [
      {
        name: 'transfer_to_human',
        args: { reason: 'billing_dispute' },
        result: { ok: true, data: { transferred_to: '+913612345678' } },
        status: 'ok',
      },
    ],
  },
]

/* ------------------------------------------------------------------ the seed */

interface StaffRow {
  readonly id: string
  readonly seed: StaffSeed
}

async function seedIdentity(): Promise<void> {
  // users and agencies carry no business_id and no RLS policy — they are reachable
  // only through memberships, so they are created outside the tenant scope.
  const users = [
    {
      id: OWNER_USER_ID,
      email: 'owner@luxefitness.in',
      name: 'Pallavi Goswami',
      role: 'owner' as const,
    },
    {
      id: MANAGER_USER_ID,
      email: 'manager@luxefitness.in',
      name: 'Rituraj Kalita',
      role: 'manager' as const,
    },
    {
      id: STAFF_USER_ID,
      email: 'staff@luxefitness.in',
      name: 'Mitali Deka',
      role: 'staff' as const,
    },
  ]

  for (const user of users) {
    await prisma.user.upsert({
      where: { id: user.id },
      update: { email: user.email, name: user.name, passwordHash: DEMO_PASSWORD_HASH },
      create: {
        id: user.id,
        email: user.email,
        name: user.name,
        passwordHash: DEMO_PASSWORD_HASH,
        emailVerified: TODAY,
      },
    })
  }
}

async function reset(tx: TenantClient): Promise<void> {
  // One delete. Every tenant table cascades from businesses, which is the point of
  // having business_id on all of them.
  await tx.business.deleteMany({ where: { id: BUSINESS_ID } })
}

async function seedBusiness(tx: TenantClient): Promise<void> {
  await tx.business.create({
    data: {
      id: BUSINESS_ID,
      name: 'Luxe Fitness Studio',
      slug: 'luxe-fitness',
      industry: 'gym',
      description:
        'Boutique strength, yoga and physiotherapy studio on Zoo Road, Guwahati. ' +
        'Small classes, four trainers, no joining fee.',
      timezone: 'Asia/Kolkata',
      address: '2nd Floor, Zoo Road Tiniali, Guwahati, Assam 781024',
      lat: 26.1699,
      lng: 91.7736,
      currency: 'INR',
      locale: 'en-IN',
      phonePublic: '+913612345678',
      website: 'https://luxefitness.in',
      status: 'active',
      recordingEnabled: false,
      retentionTranscriptDays: 180,
      retentionRecordingDays: 90,
    },
  })

  await tx.membership.createMany({
    data: [
      { userId: OWNER_USER_ID, businessId: BUSINESS_ID, role: 'owner' },
      { userId: MANAGER_USER_ID, businessId: BUSINESS_ID, role: 'manager' },
      { userId: STAFF_USER_ID, businessId: BUSINESS_ID, role: 'staff' },
    ],
  })

  await tx.businessHours.createMany({
    data: BUSINESS_HOURS.map((row) => ({
      businessId: BUSINESS_ID,
      weekday: row.weekday,
      opensAt: time(row.opens[0], row.opens[1]),
      closesAt: time(row.closes[0], row.closes[1]),
      isClosed: false,
    })),
  })

  // One full closure, one half day. `is_closed` alone cannot express the second.
  await tx.holiday.createMany({
    data: [
      {
        businessId: BUSINESS_ID,
        date: dateOnly(2026, 10, 2),
        name: 'Gandhi Jayanti',
        isClosed: true,
      },
      {
        businessId: BUSINESS_ID,
        date: dateOnly(2026, 11, 8),
        name: 'Diwali (half day)',
        isClosed: false,
        opensAt: time(9),
        closesAt: time(13),
      },
    ],
  })

  await tx.phoneNumber.create({
    data: {
      businessId: BUSINESS_ID,
      provider: 'mock',
      e164: '+913612345600',
      providerRef: 'mock-number-luxe',
      status: 'active',
      verifiedAt: TODAY,
    },
  })

  await tx.subscription.create({
    data: {
      businessId: BUSINESS_ID,
      plan: 'growth',
      status: 'active',
      currentPeriodStart: addDays(TODAY, -12),
      currentPeriodEnd: addDays(TODAY, 18),
      includedMinutes: 1500,
      minuteOverageMinor: 400,
    },
  })

  await tx.spendGuard.create({
    data: {
      businessId: BUSINESS_ID,
      dailyMinuteCap: 300,
      dailyCostCapMinor: 200_000,
      isTripped: false,
      autoReset: true,
    },
  })

  await tx.aiConfig.create({
    data: {
      businessId: BUSINESS_ID,
      agentName: 'Nova',
      greetingTemplate:
        "Thanks for calling Luxe Fitness Studio — you're speaking with our AI assistant. " +
        'How can I help?',
      persona: 'friendly',
      voiceId: 'marin',
      language: 'en-IN',
      speakingRate: 1.05,
      maxResponseWords: 45,
      allowBooking: true,
      allowCancel: true,
      allowReschedule: true,
      escalationNumber: '+913612345678',
      escalationHours: { mon_sat: '09:00-19:00', sun: '09:00-13:00' },
      voicemailMessage:
        'Sorry, nobody is free right now. Leave your name and number after the tone and ' +
        'we will call you back today.',
      customInstructions:
        'Members often ask about women-only hours — weekday mornings 6 to 8 AM. Never ' +
        'quote package prices beyond the ten-session rate; anything larger goes to the ' +
        'manager as a lead.',
      slotGranularityMin: 15,
      minNoticeMinutes: 60,
      maxAdvanceDays: 60,
    },
  })

  await tx.knowledgeEntry.createMany({
    data: FAQS.map((faq) => ({
      businessId: BUSINESS_ID,
      kind: 'faq' as const,
      question: faq.question,
      answer: faq.answer,
      isActive: true,
    })),
  })
}

async function seedCatalogue(
  tx: TenantClient,
): Promise<{ services: Map<string, string>; staff: StaffRow[] }> {
  const services = new Map<string, string>()

  for (const [index, service] of SERVICES.entries()) {
    const row = await tx.service.create({
      data: {
        businessId: BUSINESS_ID,
        name: service.name,
        description: service.description,
        priceMinor: service.priceMinor,
        currency: 'INR',
        durationMin: service.durationMin,
        bufferBeforeMin: service.bufferBeforeMin,
        bufferAfterMin: service.bufferAfterMin,
        isActive: true,
        sortOrder: index,
      },
    })
    services.set(service.key, row.id)
  }

  const staff: StaffRow[] = []

  for (const member of STAFF) {
    const row = await tx.staff.create({
      data: {
        businessId: BUSINESS_ID,
        name: member.name,
        email: member.email,
        phone: member.phone,
        color: member.color,
        isActive: true,
      },
    })
    staff.push({ id: row.id, seed: member })

    await tx.serviceStaff.createMany({
      data: member.services.map((key) => {
        const serviceId = services.get(key)
        if (!serviceId) throw new Error(`unknown service key ${key}`)
        return { serviceId, staffId: row.id }
      }),
    })

    await tx.staffSchedule.createMany({
      data: Object.entries(member.schedule).map(([weekday, hours]) => ({
        staffId: row.id,
        businessId: BUSINESS_ID,
        weekday: Number(weekday),
        startsAt: time(hours[0]),
        endsAt: time(hours[1]),
      })),
    })
  }

  // Two time-off windows, one past and one future, so the availability algorithm has
  // something to subtract in both directions.
  const nilim = staff.find((s) => s.seed.key === 'nilim')
  const ritu = staff.find((s) => s.seed.key === 'ritu')
  if (!nilim || !ritu) throw new Error('staff seed is inconsistent')

  await tx.staffTimeOff.createMany({
    data: [
      {
        staffId: nilim.id,
        businessId: BUSINESS_ID,
        startsAt: addDays(TODAY, 9),
        endsAt: addDays(TODAY, 13),
        reason: 'Conference — Indian Association of Physiotherapists',
      },
      {
        staffId: ritu.id,
        businessId: BUSINESS_ID,
        startsAt: addDays(TODAY, -20),
        endsAt: addDays(TODAY, -17),
        reason: 'Family wedding',
      },
    ],
  })

  return { services, staff }
}

async function seedCustomers(tx: TenantClient): Promise<string[]> {
  const ids: string[] = []
  const seen = new Set<string>()

  for (let i = 0; i < 40; i += 1) {
    // A stable, obviously-fake Indian mobile range. Unique per tenant by constraint.
    let phone = `+9194350${String(20000 + i).padStart(5, '0')}`
    while (seen.has(phone)) phone = `+9194350${String(int(20000, 99999)).padStart(5, '0')}`
    seen.add(phone)

    const name = `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`
    const hasEmail = rng() < 0.6

    const row = await tx.customer.create({
      data: {
        businessId: BUSINESS_ID,
        name,
        phone,
        email: hasEmail ? `${name.toLowerCase().replace(/[^a-z]+/g, '.')}${i}@example.in` : null,
        notes: rng() < 0.25 ? `Lives near ${pick(GUWAHATI_AREAS)}. Prefers morning slots.` : null,
        tags: rng() < 0.3 ? ['member'] : [],
        consentRecording: false,
        consentMarketing: rng() < 0.4,
        createdAt: addDays(TODAY, -int(1, 400)),
      },
    })
    ids.push(row.id)
  }

  return ids
}

interface SeededCall {
  readonly id: string
  readonly script: CallScript
  readonly startedAt: Date
  readonly customerId: string
}

async function seedCalls(tx: TenantClient, customerIds: string[]): Promise<SeededCall[]> {
  const calls: SeededCall[] = []

  for (let i = 0; i < 25; i += 1) {
    const script = CALL_SCRIPTS[i % CALL_SCRIPTS.length]
    if (!script) throw new Error('call script table is empty')

    const customerId = customerIds[int(0, customerIds.length - 1)]
    if (!customerId) throw new Error('no customers to attach calls to')

    const startedAt = addDays(TODAY, -int(0, 45))
    const answeredAt = addMinutes(startedAt, 0.05)
    const durationSec = 40 + script.turns.length * int(6, 11)
    const endedAt = new Date(answeredAt.getTime() + durationSec * 1000)

    const call = await tx.call.create({
      data: {
        businessId: BUSINESS_ID,
        provider: 'mock',
        providerCallSid: `mock-call-${String(i + 1).padStart(4, '0')}`,
        direction: 'inbound',
        fromNumber: `+9194350${String(20000 + int(0, 39)).padStart(5, '0')}`,
        toNumber: '+913612345600',
        customerId,
        startedAt,
        answeredAt,
        endedAt,
        lastActivityAt: endedAt,
        durationSec,
        state: script.transferred ? 'transferred' : 'ended',
        endReason: script.transferred ? 'transferred' : 'caller_hangup',
        primaryIntent: script.intent,
        intents: [script.intent],
        summary: script.summary,
        sentiment: script.sentiment,
        resolvedByAi: script.resolvedByAi,
        transferred: script.transferred,
        recordingUrl: null,
        recordingConsent: false,
        costMinor: 300 + durationSec * 12,
        tokensIn: 700 + script.turns.length * int(40, 90),
        tokensOut: 200 + script.turns.length * int(20, 45),
        createdAt: startedAt,
      },
    })

    let cursorMs = 500
    await tx.transcriptSegment.createMany({
      data: script.turns.map((turn, seq) => {
        const startedMs = cursorMs
        const spokenMs = turn.role === 'tool' ? int(120, 900) : 900 + turn.text.length * 42
        cursorMs = startedMs + spokenMs + int(200, 900)

        return {
          callId: call.id,
          businessId: BUSINESS_ID,
          seq,
          role: turn.role,
          text: turn.text,
          startedMs,
          endedMs: startedMs + spokenMs,
          // Latency is only meaningful on an assistant turn that answers a caller.
          turnLatencyMs: turn.role === 'assistant' && seq > 0 ? int(620, 1450) : null,
          toolName: turn.toolName ?? null,
        }
      }),
    })

    await tx.toolInvocation.createMany({
      data: script.tools.map((tool, index) => ({
        callId: call.id,
        businessId: BUSINESS_ID,
        turnSeq: index + 1,
        name: tool.name,
        args: tool.args,
        result: tool.result,
        status: tool.status,
        errorCode: tool.errorCode ?? null,
        durationMs: int(35, 380),
        // In production this is hash(call_id, turn_seq, name, args). The shape is what
        // matters here: unique per attempt, so a model retry collides.
        idempotencyKey: `${call.id}:${index + 1}:${tool.name}`,
        createdAt: addMinutes(startedAt, index * 0.2),
      })),
    })

    calls.push({ id: call.id, script, startedAt, customerId })
  }

  return calls
}

interface Placement {
  readonly staffId: string
  readonly serviceId: string
  readonly startsAt: Date
  readonly endsAt: Date
}

/**
 * Place 60 non-overlapping appointments across four staff, past and future.
 *
 * Overlap is checked in memory rather than left to the database on purpose: the
 * exclusion constraint is the safety net for concurrent writers, not a slot allocator,
 * and a seed that relied on catching 23P01 would be testing the wrong thing.
 */
function planAppointments(
  services: Map<string, string>,
  staff: StaffRow[],
  serviceDurations: Map<string, number>,
): Placement[] {
  const HOLIDAYS = new Set(['2026-10-02'])
  const busy = new Map<string, { start: number; end: number }[]>()
  const placements: Placement[] = []

  const overlaps = (staffId: string, start: number, end: number): boolean =>
    (busy.get(staffId) ?? []).some((slot) => start < slot.end && end > slot.start)

  // -45 days to +30 days, walked deterministically. Roughly 45/15 past/future.
  for (let offset = -45; offset <= 30 && placements.length < 60; offset += 1) {
    const day = addDays(TODAY, offset)
    const { year, month, day: dayOfMonth, weekday } = istParts(day)
    const key = `${year}-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`
    if (HOLIDAYS.has(key)) continue

    const perDay = offset < 0 ? int(0, 2) : int(0, 3)

    for (let n = 0; n < perDay && placements.length < 60; n += 1) {
      const member = staff[int(0, staff.length - 1)]
      if (!member) continue

      const window = member.seed.schedule[weekday]
      if (!window) continue

      const serviceKey = member.seed.services[int(0, member.seed.services.length - 1)]
      if (!serviceKey) continue
      const serviceId = services.get(serviceKey)
      const duration = serviceDurations.get(serviceKey)
      if (!serviceId || duration === undefined) continue

      // Quarter-hour grid, matching ai_configs.slot_granularity_min.
      const slots = Math.floor(((window[1] - window[0]) * 60 - duration) / 15)
      if (slots <= 0) continue

      const startMinutes = window[0] * 60 + int(0, slots) * 15
      const startsAt = ist(year, month, dayOfMonth, 0, startMinutes)
      const endsAt = addMinutes(startsAt, duration)

      if (overlaps(member.id, startsAt.getTime(), endsAt.getTime())) continue

      const slotsForStaff = busy.get(member.id) ?? []
      slotsForStaff.push({ start: startsAt.getTime(), end: endsAt.getTime() })
      busy.set(member.id, slotsForStaff)

      placements.push({ staffId: member.id, serviceId, startsAt, endsAt })
    }
  }

  return placements
}

async function seedAppointments(
  tx: TenantClient,
  services: Map<string, string>,
  staff: StaffRow[],
  customerIds: string[],
  calls: SeededCall[],
): Promise<number> {
  const durations = new Map(SERVICES.map((s) => [s.key, s.durationMin]))
  const placements = planAppointments(services, staff, durations)

  const bookingCalls = calls.filter((c) => c.script.intent === 'book_appointment')
  let bookingCallCursor = 0

  for (const placement of placements) {
    const isPast = placement.startsAt.getTime() < TODAY.getTime()
    const roll = rng()

    // Past appointments are mostly completed; a realistic tail of no-shows and
    // cancellations, both of which release active_range and free the slot.
    const status = isPast
      ? roll < 0.78
        ? 'completed'
        : roll < 0.9
          ? 'no_show'
          : 'cancelled'
      : roll < 0.55
        ? 'confirmed'
        : 'scheduled'

    const fromCall = rng() < 0.45 && bookingCallCursor < bookingCalls.length
    const call = fromCall ? bookingCalls[bookingCallCursor++] : undefined

    const customerId = call?.customerId ?? customerIds[int(0, customerIds.length - 1)]
    if (!customerId) throw new Error('no customer available for appointment')

    await tx.appointment.create({
      data: {
        businessId: BUSINESS_ID,
        customerId,
        serviceId: placement.serviceId,
        staffId: placement.staffId,
        startsAt: placement.startsAt,
        endsAt: placement.endsAt,
        status,
        source: call ? 'ai_call' : pick(['dashboard', 'web'] as const),
        notes: rng() < 0.2 ? 'Prefers the corner rack. Knee — go easy on lunges.' : null,
        callId: call?.id ?? null,
        cancelledAt: status === 'cancelled' ? addDays(placement.startsAt, -1) : null,
        cancellationReason:
          status === 'cancelled'
            ? pick(['Caller cancelled by phone', 'Travelling', 'Unwell'])
            : null,
        createdAt: addDays(placement.startsAt, -int(1, 10)),
      },
    })
  }

  return placements.length
}

async function seedLeads(
  tx: TenantClient,
  customerIds: string[],
  calls: SeededCall[],
): Promise<void> {
  const leadCalls = calls.filter((c) => c.script.intent === 'lead_capture')

  for (let i = 0; i < 15; i += 1) {
    const call = i < leadCalls.length ? leadCalls[i] : undefined
    const linkCustomer = rng() < 0.4
    const roll = rng()

    await tx.lead.create({
      data: {
        businessId: BUSINESS_ID,
        callId: call?.id ?? null,
        customerId: linkCustomer ? (customerIds[int(0, customerIds.length - 1)] ?? null) : null,
        name: `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
        phone: `+9194350${String(60000 + i).padStart(5, '0')}`,
        email: rng() < 0.5 ? `lead${i}@example.in` : null,
        interest: pick(LEAD_INTERESTS),
        preferredTime: pick(['Weekday mornings', 'After 6 PM', 'Sunday morning', null]),
        source: call ? 'ai_call' : pick(['web', 'walk_in']),
        status:
          roll < 0.45
            ? 'new'
            : roll < 0.65
              ? 'contacted'
              : roll < 0.82
                ? 'qualified'
                : roll < 0.92
                  ? 'converted'
                  : 'lost',
        notes: rng() < 0.4 ? `Heard about us from a member in ${pick(GUWAHATI_AREAS)}.` : null,
        valueMinor: rng() < 0.5 ? int(5, 60) * 10_000 : null,
        createdAt: addDays(TODAY, -int(0, 60)),
      },
    })
  }
}

async function seedUsage(tx: TenantClient): Promise<void> {
  // Thirty days of rollups, so the usage chart on the billing screen is not empty.
  for (let offset = 29; offset >= 0; offset -= 1) {
    const day = addDays(TODAY, -offset)
    const { year, month, day: dayOfMonth } = istParts(day)
    const periodStart = dateOnly(year, month, dayOfMonth)
    const callCount = int(4, 22)

    await tx.usageRecord.createMany({
      data: [
        { businessId: BUSINESS_ID, periodStart, metric: 'calls', value: callCount },
        {
          businessId: BUSINESS_ID,
          periodStart,
          metric: 'minutes',
          value: Number((callCount * (1.4 + rng())).toFixed(2)),
        },
        { businessId: BUSINESS_ID, periodStart, metric: 'appointments', value: int(1, 8) },
        {
          businessId: BUSINESS_ID,
          periodStart,
          metric: 'ai_tokens',
          value: callCount * int(900, 1800),
        },
      ],
      skipDuplicates: true,
    })
  }
}

async function main(): Promise<void> {
  const started = Date.now()

  await seedIdentity()

  const counts = await withTenant(
    BUSINESS_ID,
    async (tx) => {
      await reset(tx)
      await seedBusiness(tx)

      const { services, staff } = await seedCatalogue(tx)
      const customerIds = await seedCustomers(tx)
      const calls = await seedCalls(tx, customerIds)
      const appointments = await seedAppointments(tx, services, staff, customerIds, calls)
      await seedLeads(tx, customerIds, calls)
      await seedUsage(tx)

      return {
        services: services.size,
        staff: staff.length,
        customers: customerIds.length,
        calls: calls.length,
        appointments,
      }
    },
    // The whole seed is one transaction, and it writes a few thousand rows.
    { timeoutMs: 120_000, maxWaitMs: 20_000 },
  )

  console.log(
    [
      '',
      `  Seeded Luxe Fitness Studio (${BUSINESS_ID}) in ${Date.now() - started} ms`,
      '',
      `    services       ${counts.services}`,
      `    staff          ${counts.staff}`,
      `    customers      ${counts.customers}`,
      `    appointments   ${counts.appointments}`,
      `    calls          ${counts.calls} (with transcripts and tool traces)`,
      '    leads          15',
      '    FAQs           12',
      '',
      '    Sign in at /login with any of:',
      '      owner@luxefitness.in    manager@luxefitness.in    staff@luxefitness.in',
      `      password: ${DEMO_PASSWORD}`,
      '',
      '    Dashboard: /app/luxe-fitness',
      '',
    ].join('\n'),
  )
}

main()
  .catch((error: unknown) => {
    console.error('\n  x seed failed\n')
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => {
    void prisma.$disconnect()
  })
