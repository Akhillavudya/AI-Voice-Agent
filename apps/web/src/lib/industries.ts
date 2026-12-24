/**
 * The industry catalogue. One table, two jobs.
 *
 * Marketing reads it to build `/industries/[slug]`. Onboarding reads it to prefill
 * step 2 onwards, which is the difference between a salon owner confirming six
 * services and a salon owner typing forty fields at 11pm. Every default here is a
 * starting point the owner edits, never a value we quietly keep.
 *
 * Prices are paise (CLAUDE.md #8) and reflect mid-market Indian pricing in a tier-2
 * city. Durations are minutes of chair/room time, buffers excluded — the buffer is a
 * separate field because it is a policy, not a duration (DATABASE.md 4.3).
 */

export interface IndustryService {
  readonly name: string
  readonly durationMin: number
  readonly priceMinor: number
  readonly bufferAfterMin?: number
}

export interface IndustryFaq {
  readonly question: string
  readonly answer: string
}

export interface IndustryHours {
  /** 0 = Sunday. Missing weekday means closed. */
  readonly weekday: number
  readonly opensAt: string
  readonly closesAt: string
}

export interface Industry {
  readonly slug: string
  readonly name: string
  /** What this business calls the people who do the work. */
  readonly staffNoun: string
  readonly staffNounPlural: string
  /** Marketing page. */
  readonly headline: string
  readonly sub: string
  readonly missedCallCost: string
  readonly painPoints: readonly string[]
  /** A real exchange this industry's callers actually have. */
  readonly sampleTurns: readonly { readonly who: 'agent' | 'caller'; readonly text: string }[]
  /** Onboarding defaults. */
  readonly services: readonly IndustryService[]
  readonly hours: readonly IndustryHours[]
  readonly faqs: readonly IndustryFaq[]
  readonly greetingSuffix: string
}

const SIX_DAY_HOURS: readonly IndustryHours[] = [
  { weekday: 1, opensAt: '10:00', closesAt: '20:00' },
  { weekday: 2, opensAt: '10:00', closesAt: '20:00' },
  { weekday: 3, opensAt: '10:00', closesAt: '20:00' },
  { weekday: 4, opensAt: '10:00', closesAt: '20:00' },
  { weekday: 5, opensAt: '10:00', closesAt: '20:00' },
  { weekday: 6, opensAt: '10:00', closesAt: '20:00' },
  { weekday: 0, opensAt: '11:00', closesAt: '18:00' },
]

export const INDUSTRIES: readonly Industry[] = [
  {
    slug: 'salon',
    name: 'Salon & spa',
    staffNoun: 'Stylist',
    staffNounPlural: 'Stylists',
    headline: 'Your chair is busy. Your phone should not be.',
    sub: 'Nova answers while you are mid-colour, checks the stylist your caller asks for, and books the slot before they call the salon down the road.',
    missedCallCost: 'A missed salon call is roughly ₹900 of walk-out.',
    painPoints: [
      'The phone rings when both hands are in someone else’s hair.',
      'Callers ask for a stylist by name, and the answer changes hourly.',
      'Evening and Sunday enquiries arrive when nobody is at the desk.',
    ],
    sampleTurns: [
      { who: 'caller', text: 'Do you have anything with Rituparna tomorrow evening?' },
      {
        who: 'agent',
        text: 'Rituparna has 6:30 or 7:15 pm tomorrow. Which suits you?',
      },
      { who: 'caller', text: '6:30 works. And how much is the keratin?' },
      { who: 'agent', text: 'Keratin smoothening is ₹4,500 and runs about two hours.' },
    ],
    services: [
      { name: 'Haircut & styling', durationMin: 45, priceMinor: 60_000, bufferAfterMin: 10 },
      { name: 'Hair colour (global)', durationMin: 120, priceMinor: 280_000, bufferAfterMin: 15 },
      { name: 'Keratin smoothening', durationMin: 120, priceMinor: 450_000, bufferAfterMin: 15 },
      { name: 'Manicure & pedicure', durationMin: 60, priceMinor: 120_000 },
      { name: 'Facial (classic)', durationMin: 60, priceMinor: 150_000 },
      { name: 'Threading & waxing', durationMin: 30, priceMinor: 40_000 },
    ],
    hours: SIX_DAY_HOURS,
    faqs: [
      {
        question: 'Do you take walk-ins?',
        answer: 'Walk-ins are welcome, but appointments always get priority on the chair.',
      },
      {
        question: 'Do you have parking?',
        answer: 'Street parking is available in front, and there is a paid lot next door.',
      },
    ],
    greetingSuffix: 'How can I help you today?',
  },
  {
    slug: 'dental',
    name: 'Dental clinic',
    staffNoun: 'Doctor',
    staffNounPlural: 'Doctors',
    headline: 'Toothache does not wait for reception hours.',
    sub: 'Nova triages the caller, books the right chair-time for the right procedure, and hands an emergency straight to you instead of to voicemail.',
    missedCallCost: 'A missed new-patient call is roughly ₹4,000 of first-visit revenue.',
    painPoints: [
      'The front desk is with a patient when a new one calls.',
      'Emergencies and routine cleanings need different answers, fast.',
      'Nobody should be quoting treatment prices from memory.',
    ],
    sampleTurns: [
      { who: 'caller', text: 'I have a badly chipped tooth, can someone see me today?' },
      {
        who: 'agent',
        text: 'I can get you in at 4:15 pm today with Dr Nilim. Shall I hold it?',
      },
      { who: 'caller', text: 'Yes please. Do you take insurance?' },
      {
        who: 'agent',
        text: 'We do cashless with four insurers. The desk will confirm yours when you arrive.',
      },
    ],
    services: [
      { name: 'Consultation', durationMin: 20, priceMinor: 50_000 },
      { name: 'Scaling & polishing', durationMin: 45, priceMinor: 120_000, bufferAfterMin: 10 },
      { name: 'Root canal (single sitting)', durationMin: 90, priceMinor: 600_000 },
      { name: 'Tooth extraction', durationMin: 40, priceMinor: 200_000 },
      { name: 'Filling', durationMin: 30, priceMinor: 150_000 },
      { name: 'Teeth whitening', durationMin: 60, priceMinor: 800_000 },
    ],
    hours: [
      { weekday: 1, opensAt: '09:30', closesAt: '19:00' },
      { weekday: 2, opensAt: '09:30', closesAt: '19:00' },
      { weekday: 3, opensAt: '09:30', closesAt: '19:00' },
      { weekday: 4, opensAt: '09:30', closesAt: '19:00' },
      { weekday: 5, opensAt: '09:30', closesAt: '19:00' },
      { weekday: 6, opensAt: '09:30', closesAt: '14:00' },
    ],
    faqs: [
      {
        question: 'Is the first consultation charged?',
        answer: 'The consultation is ₹500 and is adjusted against treatment taken the same week.',
      },
      {
        question: 'What should I do for a dental emergency after hours?',
        answer: 'Call the same number and ask for a person. Nova transfers emergencies straight to the on-call doctor.',
      },
    ],
    greetingSuffix: 'Are you calling about an appointment?',
  },
  {
    slug: 'gym',
    name: 'Gym & fitness studio',
    staffNoun: 'Trainer',
    staffNounPlural: 'Trainers',
    headline: 'Every trial-class call is a membership you nearly had.',
    sub: 'Nova books trial sessions, quotes the plan the caller asked about, and captures the lead when they say they will think about it.',
    missedCallCost: 'A missed enquiry is roughly ₹12,000 of annual membership.',
    painPoints: [
      'Enquiry calls arrive during class, when every trainer is on the floor.',
      'Prospects ask for pricing and never call back if nobody picks up.',
      'Trial bookings need a trainer free, not just a room free.',
    ],
    sampleTurns: [
      { who: 'caller', text: 'What do you charge for personal training?' },
      {
        who: 'agent',
        text: 'A personal training session is ₹1,200 for an hour, and the trial day pass is free.',
      },
      { who: 'caller', text: 'Can I try tomorrow morning?' },
      { who: 'agent', text: 'Abhijit has 6:30 or 7:00 am. Which would you like?' },
    ],
    services: [
      { name: 'Trial day pass', durationMin: 60, priceMinor: 0 },
      { name: 'Personal training session', durationMin: 60, priceMinor: 120_000 },
      { name: 'Fitness assessment', durationMin: 45, priceMinor: 80_000 },
      { name: 'Yoga class', durationMin: 60, priceMinor: 50_000 },
      { name: 'Nutrition consultation', durationMin: 45, priceMinor: 150_000 },
    ],
    hours: [
      { weekday: 1, opensAt: '05:30', closesAt: '22:00' },
      { weekday: 2, opensAt: '05:30', closesAt: '22:00' },
      { weekday: 3, opensAt: '05:30', closesAt: '22:00' },
      { weekday: 4, opensAt: '05:30', closesAt: '22:00' },
      { weekday: 5, opensAt: '05:30', closesAt: '22:00' },
      { weekday: 6, opensAt: '06:00', closesAt: '20:00' },
      { weekday: 0, opensAt: '07:00', closesAt: '13:00' },
    ],
    faqs: [
      {
        question: 'Is there a joining fee?',
        answer: 'There is a one-time ₹1,000 registration fee, waived on annual plans.',
      },
      {
        question: 'Do you have a ladies-only slot?',
        answer: 'Yes, the studio floor is ladies-only from 11 am to 1 pm on weekdays.',
      },
    ],
    greetingSuffix: 'How can I help?',
  },
  {
    slug: 'clinic',
    name: 'Doctor & polyclinic',
    staffNoun: 'Doctor',
    staffNounPlural: 'Doctors',
    headline: 'A full waiting room should not mean an unanswered phone.',
    sub: 'Nova books the right doctor at the right hour, tells callers what is actually open today, and passes urgent cases to a human immediately.',
    missedCallCost: 'A missed call is a patient who books at the clinic that answered.',
    painPoints: [
      'Consultation hours differ by doctor and change every week.',
      'Reception cannot answer while registering a patient.',
      'Callers need honest answers about waiting time and fees.',
    ],
    sampleTurns: [
      { who: 'caller', text: 'Is Dr Sharma sitting today?' },
      {
        who: 'agent',
        text: 'Dr Sharma consults 6 to 8 pm today. The next free slot is 6:40 pm.',
      },
      { who: 'caller', text: 'What is the consultation fee?' },
      { who: 'agent', text: 'A first consultation is ₹700 and a follow-up within 15 days is free.' },
    ],
    services: [
      { name: 'First consultation', durationMin: 20, priceMinor: 70_000 },
      { name: 'Follow-up consultation', durationMin: 15, priceMinor: 30_000 },
      { name: 'Health check package', durationMin: 60, priceMinor: 250_000 },
      { name: 'Vaccination', durationMin: 15, priceMinor: 100_000 },
    ],
    hours: [
      { weekday: 1, opensAt: '09:00', closesAt: '13:00' },
      { weekday: 1, opensAt: '17:00', closesAt: '20:30' },
      { weekday: 2, opensAt: '09:00', closesAt: '13:00' },
      { weekday: 2, opensAt: '17:00', closesAt: '20:30' },
      { weekday: 3, opensAt: '09:00', closesAt: '13:00' },
      { weekday: 3, opensAt: '17:00', closesAt: '20:30' },
      { weekday: 4, opensAt: '09:00', closesAt: '13:00' },
      { weekday: 4, opensAt: '17:00', closesAt: '20:30' },
      { weekday: 5, opensAt: '09:00', closesAt: '13:00' },
      { weekday: 5, opensAt: '17:00', closesAt: '20:30' },
      { weekday: 6, opensAt: '09:00', closesAt: '13:00' },
    ],
    faqs: [
      {
        question: 'Do you accept walk-ins?',
        answer: 'Walk-ins are seen after booked patients, so the wait can be long in the evening.',
      },
      {
        question: 'Do you have a lab on site?',
        answer: 'Basic pathology is collected on site; reports come by evening the same day.',
      },
    ],
    greetingSuffix: 'How can I help you?',
  },
  {
    slug: 'auto-service',
    name: 'Auto service & detailing',
    staffNoun: 'Technician',
    staffNounPlural: 'Technicians',
    headline: 'The bay is loud. Nova is not.',
    sub: 'Nova books slots against real bay capacity, quotes only the jobs on your price list, and takes the customer’s number when the job needs an estimate.',
    missedCallCost: 'A missed service call is roughly ₹3,500 of workshop revenue.',
    painPoints: [
      'Nobody hears the phone over an impact wrench.',
      'Every job takes a different bay-hour, so a diary is not enough.',
      'Quotes get invented on the phone and argued about at pickup.',
    ],
    sampleTurns: [
      { who: 'caller', text: 'How much for a full service on a Swift?' },
      {
        who: 'agent',
        text: 'A general service is ₹3,200 and takes about three hours. Shall I book you in?',
      },
      { who: 'caller', text: 'Can you do Saturday morning?' },
      { who: 'agent', text: 'Saturday 9:00 am is free in bay two. May I take your name?' },
    ],
    services: [
      { name: 'General service', durationMin: 180, priceMinor: 320_000, bufferAfterMin: 30 },
      { name: 'Oil change', durationMin: 45, priceMinor: 150_000 },
      { name: 'Wheel alignment & balancing', durationMin: 60, priceMinor: 90_000 },
      { name: 'Full detailing', durationMin: 240, priceMinor: 600_000, bufferAfterMin: 30 },
      { name: 'AC service', durationMin: 90, priceMinor: 250_000 },
    ],
    hours: [
      { weekday: 1, opensAt: '09:00', closesAt: '19:00' },
      { weekday: 2, opensAt: '09:00', closesAt: '19:00' },
      { weekday: 3, opensAt: '09:00', closesAt: '19:00' },
      { weekday: 4, opensAt: '09:00', closesAt: '19:00' },
      { weekday: 5, opensAt: '09:00', closesAt: '19:00' },
      { weekday: 6, opensAt: '09:00', closesAt: '19:00' },
    ],
    faqs: [
      {
        question: 'Do you offer pickup and drop?',
        answer: 'Pickup and drop is free within 5 km and ₹300 beyond that.',
      },
      {
        question: 'How long does a general service take?',
        answer: 'About three hours if the car is dropped before 11 am.',
      },
    ],
    greetingSuffix: 'What can I do for you?',
  },
  {
    slug: 'coaching',
    name: 'Coaching & tuition centre',
    staffNoun: 'Faculty',
    staffNounPlural: 'Faculty',
    headline: 'Admission season is a phone queue. Answer all of it.',
    sub: 'Nova books demo classes, answers the fee and batch questions parents actually ask, and captures every enquiry with the student’s class and stream.',
    missedCallCost: 'A missed admission enquiry is a full year of fees.',
    painPoints: [
      'Enquiries spike in one month and nobody can staff for it.',
      'Parents ask the same six questions about fees, batches and timings.',
      'Demo-class slots need a faculty member free, not just a room.',
    ],
    sampleTurns: [
      { who: 'caller', text: 'My daughter is in class 11, science. Do you have a batch?' },
      {
        who: 'agent',
        text: 'The class 11 science batch runs Monday to Friday, 4 to 6:30 pm. Would you like a demo class?',
      },
      { who: 'caller', text: 'Yes, and what are the fees?' },
      { who: 'agent', text: 'The annual fee for that batch is ₹48,000, payable in three instalments.' },
    ],
    services: [
      { name: 'Demo class', durationMin: 60, priceMinor: 0 },
      { name: 'Counselling session', durationMin: 30, priceMinor: 0 },
      { name: 'Doubt-clearing session', durationMin: 45, priceMinor: 50_000 },
    ],
    hours: [
      { weekday: 1, opensAt: '14:00', closesAt: '20:00' },
      { weekday: 2, opensAt: '14:00', closesAt: '20:00' },
      { weekday: 3, opensAt: '14:00', closesAt: '20:00' },
      { weekday: 4, opensAt: '14:00', closesAt: '20:00' },
      { weekday: 5, opensAt: '14:00', closesAt: '20:00' },
      { weekday: 6, opensAt: '10:00', closesAt: '18:00' },
    ],
    faqs: [
      {
        question: 'Is there a demo class before joining?',
        answer: 'Yes, one free demo class per student, on any weekday.',
      },
      {
        question: 'Can fees be paid in instalments?',
        answer: 'Annual fees can be split into three instalments across the year.',
      },
    ],
    greetingSuffix: 'How can I help?',
  },
  {
    slug: 'veterinary',
    name: 'Veterinary clinic',
    staffNoun: 'Vet',
    staffNounPlural: 'Vets',
    headline: 'A worried pet parent should never hear a busy tone.',
    sub: 'Nova books consultations and vaccinations, tells callers what is urgent, and puts a genuine emergency through to you in one step.',
    missedCallCost: 'A missed call is a pet seen somewhere else, and an owner lost for years.',
    painPoints: [
      'Consultation and surgery hours are different every day.',
      'Owners call in a panic and need a human quickly.',
      'Vaccination schedules are the most-asked question and the least fun to repeat.',
    ],
    sampleTurns: [
      { who: 'caller', text: 'My dog has not eaten since morning, can I bring him in?' },
      {
        who: 'agent',
        text: 'Yes. Dr Mitali is free at 5:30 pm today. If it feels urgent I can put you through now.',
      },
      { who: 'caller', text: '5:30 is fine. He is a two-year-old labrador.' },
      { who: 'agent', text: 'Booked for 5:30 pm. May I have your name and number?' },
    ],
    services: [
      { name: 'Consultation', durationMin: 20, priceMinor: 60_000 },
      { name: 'Vaccination', durationMin: 15, priceMinor: 90_000 },
      { name: 'Grooming', durationMin: 90, priceMinor: 120_000 },
      { name: 'Deworming', durationMin: 15, priceMinor: 40_000 },
    ],
    hours: SIX_DAY_HOURS,
    faqs: [
      {
        question: 'Do you treat cats as well as dogs?',
        answer: 'Yes, and small pets including rabbits and birds.',
      },
      {
        question: 'Do you do home visits?',
        answer: 'Home visits are available within the city for an extra ₹800.',
      },
    ],
    greetingSuffix: 'How can I help you and your pet?',
  },
] as const

const BY_SLUG = new Map(INDUSTRIES.map((industry) => [industry.slug, industry]))

export function findIndustry(slug: string): Industry | undefined {
  return BY_SLUG.get(slug)
}

/** Onboarding falls back to this when a business picks "something else". */
export const GENERIC_INDUSTRY: Industry = {
  slug: 'other',
  name: 'Something else',
  staffNoun: 'Team member',
  staffNounPlural: 'Team',
  headline: 'An AI receptionist for whatever you do.',
  sub: 'Nova learns your services, your hours and your answers, then answers the phone the way you would.',
  missedCallCost: 'Every unanswered call is a customer who called someone else.',
  painPoints: [],
  sampleTurns: [],
  services: [{ name: 'Standard appointment', durationMin: 30, priceMinor: 50_000 }],
  hours: SIX_DAY_HOURS,
  faqs: [],
  greetingSuffix: 'How can I help you today?',
}

export function industryOr(slug: string): Industry {
  return BY_SLUG.get(slug) ?? GENERIC_INDUSTRY
}

/**
 * The greeting Nova opens with. The AI disclosure is not optional and not a setting —
 * COMPLIANCE.md 2 requires it in the first utterance, and `ai_configs` has a CHECK
 * that rejects a greeting without it.
 */
export function defaultGreeting(businessName: string, industrySlug: string): string {
  const industry = industryOr(industrySlug)
  return `Thanks for calling ${businessName} — you're speaking with our AI assistant. ${industry.greetingSuffix}`
}

export function defaultVoicemail(businessName: string): string {
  return `Sorry, nobody is free at ${businessName} right now. Leave your name and number after the tone and we'll call you back.`
}
