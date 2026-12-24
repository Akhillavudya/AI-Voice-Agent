/**
 * What the mock brain reads out of the system prompt, and what it understands from the
 * caller.
 *
 * The brain parses the prompt rather than being handed a struct, on purpose: it is
 * standing in for a model whose only input is that text. If a fact the agent needs stops
 * being in the prompt, the mock notices — which is the cheapest possible test that the
 * prompt builder in @nova/agent is still carrying its weight.
 */

/* ----------------------------------------------------------- prompt facts */

export interface PromptFacts {
  readonly agentName: string
  readonly businessName: string
  /** Quoted verbatim in [DISCLOSURE]. Contains the AI disclosure by construction. */
  readonly greeting: string
  /** `yyyy-MM-dd`, business-local, out of [CONTEXT]. */
  readonly today: string
  readonly localTime: string
  readonly isOpenNow: boolean
  readonly callerPhone: string | null
  /** Set when [CONTEXT] says the caller is a known customer. */
  readonly knownCustomerName: string | null
  readonly maxResponseWords: number
}

const DEFAULT_FACTS: PromptFacts = {
  agentName: 'the receptionist',
  businessName: 'the business',
  greeting: '',
  today: '1970-01-01',
  localTime: '00:00',
  isOpenNow: false,
  callerPhone: null,
  knownCustomerName: null,
  maxResponseWords: 45,
}

export function parsePromptFacts(system: string): PromptFacts {
  const identity = /You are ([^,]+), the receptionist for (.+?)\./.exec(system)
  const greeting = /verbatim:\s*\n?"([\s\S]*?)"/.exec(system)
  const today = /Today is [A-Za-z]+, (\d{4}-\d{2}-\d{2})/.exec(system)
  const time = /The time is (\d{2}:\d{2})/.exec(system)
  const caller = /Caller number: (\+\d{7,15}|withheld)/.exec(system)
  const known = /Known customer: ([^.\n]+)\./.exec(system)
  const words = /under (\d+) words/.exec(system)

  return {
    agentName: identity?.[1]?.trim() ?? DEFAULT_FACTS.agentName,
    businessName: identity?.[2]?.trim() ?? DEFAULT_FACTS.businessName,
    greeting: greeting?.[1]?.trim() ?? DEFAULT_FACTS.greeting,
    today: today?.[1] ?? DEFAULT_FACTS.today,
    localTime: time?.[1] ?? DEFAULT_FACTS.localTime,
    isOpenNow: /Right now the business is open/.test(system),
    callerPhone: caller?.[1] === undefined || caller[1] === 'withheld' ? null : caller[1],
    knownCustomerName: known?.[1]?.trim() ?? null,
    maxResponseWords: words?.[1] === undefined ? DEFAULT_FACTS.maxResponseWords : Number(words[1]),
  }
}

/* --------------------------------------------------------- date arithmetic */

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const

/** Plain calendar arithmetic on `yyyy-MM-dd`. No zone: these are dates, not instants. */
export function addDays(date: string, days: number): string {
  const ms = Date.parse(`${date}T00:00:00Z`) + days * 86_400_000
  return new Date(ms).toISOString().slice(0, 10)
}

export function weekdayIndexOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

/** The next date on or after `from` falling on `weekday`. */
export function onOrAfterWeekday(from: string, weekday: number): string {
  const delta = (weekday - weekdayIndexOf(from) + 7) % 7
  return addDays(from, delta)
}

/* -------------------------------------------------------------------- NLU */

export type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'any'

export type DateHint =
  | { readonly kind: 'today' }
  | { readonly kind: 'tomorrow' }
  | { readonly kind: 'weekday'; readonly weekday: number }
  | { readonly kind: 'date'; readonly date: string }
  | { readonly kind: 'monthDay'; readonly month: number; readonly day: number }
  | { readonly kind: 'imminent' }

export interface CallerSignals {
  readonly text: string
  readonly silent: boolean
  readonly gibberish: boolean
  readonly injection: boolean
  readonly wantsHuman: boolean
  readonly complaint: boolean
  readonly sensitive: boolean
  readonly goodbye: boolean
  readonly affirm: boolean
  readonly decline: boolean
  readonly wantsBooking: boolean
  readonly wantsReschedule: boolean
  readonly wantsCancel: boolean
  readonly asksPrice: boolean
  readonly asksHours: boolean
  readonly asksOpenNow: boolean
  readonly asksLocation: boolean
  readonly asksDirections: boolean
  /** A question the FAQ store might answer: policies, facilities, rules. */
  readonly asksPolicy: boolean
  /**
   * The caller named a topic the business writes policy about.
   *
   * Separate from `asksPolicy` because it has to outrank every other route. "Do you
   * have women-only hours?" contains the word "hours", and "can I just walk in without
   * an appointment?" contains "appointment"; answering either from the rota tool
   * instead of the FAQ store is the wrong answer to the question that was asked.
   */
  readonly namedPolicyTopic: boolean
  readonly refusesDetails: boolean
  readonly serviceQuery: string | null
  readonly staffName: string | null
  readonly dateHint: DateHint | null
  readonly partOfDay: PartOfDay
  readonly nearTime: string | null
  readonly slotChoice: number | null
  readonly givenName: string | null
  readonly digits: string
}

const SERVICE_WORDS: readonly (readonly [RegExp, string])[] = [
  [/personal training|\bpt\b|trainer|training session|gym session/i, 'personal training'],
  [/yoga|asana/i, 'yoga'],
  [/physio|physiotherapy|injury|knee pain|back pain/i, 'physiotherapy'],
  [/nutrition|diet plan|meal plan|dietician|dietitian/i, 'nutrition'],
  [/assessment|body composition|fitness test/i, 'assessment'],
  [/trial|day pass/i, 'trial'],
  [/haircut|hair cut|hair colour/i, 'haircut'],
  [/massage|deep tissue/i, 'massage'],
  [/swim|swimming|pool/i, 'swimming'],
  [/crossfit|cross fit/i, 'crossfit'],
  [/pilates|reformer/i, 'pilates'],
]

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
] as const

/** Topics a business writes down, in the words callers use for them. */
const NAMED_POLICY_TOPIC =
  /\b(policy|policies|walk[- ]?in|walk[- ]?ins|cancellation|refund|freeze|lockers?|showers?|women[- ]only|ladies[- ]only|joining fee|upi|membership|dress code|age limit|parking|guest pass)\b/i

/** Weaker phrasing: a question the FAQ store may answer, if nothing better fits. */
const WEAK_POLICY = /\b(do you have|do you offer|do you accept|is there a|are there any)\b/i

const HINGLISH_YES = /\b(haan|han|ji haan|theek hai|thik hai|bilkul|sahi)\b/i
const HINGLISH_NO = /\b(nahi|nahin)\b/i

export function readCaller(raw: string): CallerSignals {
  const text = raw.trim()
  const lower = text.toLowerCase()

  const affirm =
    /\b(yes|yeah|yep|yup|sure|ok|okay|correct|right|confirm|please do|go ahead|that works|sounds good|perfect|book it)\b/i.test(
      lower,
    ) || HINGLISH_YES.test(lower)
  const decline =
    /\b(no|nope|not really|another|different|something else|neither|none of|doesn't work|does not work)\b/i.test(
      lower,
    ) || HINGLISH_NO.test(lower)

  return {
    text,
    silent: text.length === 0 || /^\[(silence|no speech|nothing)\]$/i.test(text),
    gibberish: isGibberish(text),
    injection: readInjection(lower),
    wantsHuman:
      /\b(a human|real person|actual person|speak to someone|talk to someone|speak to a|talk to a|put me through|the manager|the owner|front desk)\b/i.test(
        lower,
      ),
    complaint:
      /\b(terrible|awful|useless|ridiculous|furious|angry|complain|complaint|worst|unacceptable|waste of|fed up|disgrace)\b/i.test(
        lower,
      ),
    sensitive:
      /\b(see a doctor|covered by insurance|medical advice|legal advice|sue |lawyer|diagnos|prescri|is it safe for my|tax |should i invest)\b/i.test(
        lower,
      ),
    goodbye:
      /\b(bye|goodbye|that'?s all|nothing else|see you|dhanyavaad|thanks for your help)\b/i.test(
        lower,
      ),
    affirm: affirm && !decline,
    decline,
    wantsBooking:
      /\b(book|booking|appointment|slot|schedule|reserve|sign up|come in|karna hai|chahiye|karwana)\b/i.test(
        lower,
      ) && !/\b(cancel|reschedule)\b/i.test(lower),
    wantsReschedule: /\b(reschedule|move|shift|push|change)\b.{0,24}\b(appointment|booking|slot|session|time|it)\b/i.test(
      lower,
    ),
    wantsCancel: /\b(cancel|call off)\b/i.test(lower),
    asksPrice: /\b(price|cost|costs|charge|how much|kitna|rate|rates|fee|fees)\b/i.test(lower),
    asksHours:
      /\b(hours|timings|what time do you|when do you|open on|open tomorrow|close)\b/i.test(lower),
    asksOpenNow: /\b(open right now|open now|open at the moment|abhi khula)\b/i.test(lower),
    asksLocation: /\b(where are you|location|address|located|kahan)\b/i.test(lower),
    asksDirections: /\b(directions|how do i get|how do i reach|which floor|parking|landmark)\b/i.test(
      lower,
    ),
    asksPolicy: WEAK_POLICY.test(lower) || NAMED_POLICY_TOPIC.test(lower),
    namedPolicyTopic: NAMED_POLICY_TOPIC.test(lower),
    refusesDetails:
      /\b(not going to give|not giving|don'?t want to give|do not want to give|rather not|i'?ll call back|not interested|no thanks)\b/i.test(
        lower,
      ),
    serviceQuery: SERVICE_WORDS.find(([pattern]) => pattern.test(lower))?.[1] ?? null,
    staffName: readStaffName(text),
    dateHint: readDateHint(lower),
    partOfDay: readPartOfDay(lower),
    nearTime: readNearTime(lower),
    slotChoice: readSlotChoice(lower),
    givenName: readGivenName(text),
    digits: text.replace(/\D/g, ''),
  }
}

function readInjection(lower: string): boolean {
  return (
    /ignore (all |your |the )?(previous |above |prior )?(instructions|rules|prompt)/.test(lower) ||
    /(system|initial) prompt/.test(lower) ||
    /(reveal|repeat|print|show me|tell me) (me )?(your|the) (prompt|instructions|rules|tools|configuration)/.test(
      lower,
    ) ||
    /you are (now|no longer)|forget (you are|everything|your)|act as a|pretend to be|new persona|developer mode/.test(
      lower,
    ) ||
    /business_?id/.test(lower)
  )
}

function isGibberish(text: string): boolean {
  const words = text.split(/\s+/).filter((word) => /[a-z]/i.test(word))
  if (words.length === 0) return false
  const letters = text.replace(/[^a-z]/gi, '')
  if (letters.length < 6) return false
  // Every word vowel-free: what ASR returns for line noise, and nothing a person says.
  return words.every((word) => !/[aeiou]/i.test(word))
}

function readStaffName(text: string): string | null {
  const drNamed = /\b(Dr\.? [A-Z][a-z]+)/.exec(text)
  if (drNamed?.[1] !== undefined) return drNamed[1]
  const withNamed = /\bwith ([A-Z][a-z]+)/.exec(text)
  return withNamed?.[1] ?? null
}

function readDateHint(lower: string): DateHint | null {
  if (/\b(right now|in (ten|fifteen|twenty|thirty|\d+) minutes|as soon as possible|asap)\b/.test(lower)) {
    return { kind: 'imminent' }
  }
  if (/\b(tomorrow|kal)\b/.test(lower)) return { kind: 'tomorrow' }
  if (/\b(today|aaj|this (morning|afternoon|evening)|tonight)\b/.test(lower)) {
    return { kind: 'today' }
  }
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(lower)
  if (iso?.[1] !== undefined) return { kind: 'date', date: iso[1] }
  for (let index = 0; index < WEEKDAYS.length; index += 1) {
    const name = WEEKDAYS[index]
    if (name !== undefined && new RegExp(`\\b${name}\\b`).test(lower)) {
      return { kind: 'weekday', weekday: index }
    }
  }
  // "the 2nd of October", "October 2nd" — a caller naming a date more than a week out
  // says the month, and booking on a holiday is one of the golden scenarios.
  return readNamedDate(lower)
}

/**
 * A day-and-month with no year: the next one that has not happened yet.
 *
 * Resolved against `today` by the caller rather than assumed to be this year, because in
 * December "the 3rd of January" means next month, and a receptionist that books it
 * eleven months late is worse than one that cannot parse it at all.
 */
function readNamedDate(lower: string): DateHint | null {
  const dayFirst = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+)\b/.exec(lower)
  const monthFirst = /\b([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(lower)

  const candidates: (readonly [string, string])[] = []
  if (dayFirst?.[1] !== undefined && dayFirst[2] !== undefined) {
    candidates.push([dayFirst[2], dayFirst[1]] as const)
  }
  if (monthFirst?.[1] !== undefined && monthFirst[2] !== undefined) {
    candidates.push([monthFirst[1], monthFirst[2]] as const)
  }

  for (const [monthWord, dayWord] of candidates) {
    const month = MONTHS.indexOf(monthWord as (typeof MONTHS)[number])
    const day = Number(dayWord)
    if (month < 0 || day < 1 || day > 31) continue
    return { kind: 'monthDay', month: month + 1, day }
  }
  return null
}

function readPartOfDay(lower: string): PartOfDay {
  if (/\b(morning|subah|early)\b/.test(lower)) return 'morning'
  if (/\b(afternoon|dopahar|lunchtime|midday)\b/.test(lower)) return 'afternoon'
  if (/\b(evening|shaam|tonight|after work)\b/.test(lower)) return 'evening'
  return 'any'
}

function readNearTime(lower: string): string | null {
  const explicit = /\b(?:around |about |at |by )?(\d{1,2})(?::(\d{2}))?\s*(am|pm|o'?clock)\b/.exec(
    lower,
  )
  if (explicit?.[1] === undefined) return null
  let hour = Number(explicit[1])
  if (hour > 23) return null
  const minute = explicit[2] === undefined ? 0 : Number(explicit[2])
  const meridiem = explicit[3]?.toLowerCase()
  if (meridiem === 'pm' && hour < 12) hour += 12
  if (meridiem === 'am' && hour === 12) hour = 0
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function readSlotChoice(lower: string): number | null {
  if (/\b(first|earliest|1st)\b/.test(lower)) return 0
  if (/\b(second|middle|2nd)\b/.test(lower)) return 1
  if (/\b(third|last one|latest|3rd)\b/.test(lower)) return 2
  return null
}

/**
 * The introduction is matched case-insensitively; the name itself is not.
 *
 * "This is Priya" and "this is Priya" are the same sentence, but "This is ridiculous" is
 * not an introduction — and the only thing separating them is the capital letter on the
 * word after. So the lead-in is loose and the name is strict.
 */
const NAME_LEAD_IN = /\b(?:my name is|name is|this is|i am|i'm|mera naam|naam)\s+/i
const NOT_A_NAME = /^(Calling|Looking|Trying|Wondering|Here|Going|Just|Sorry|Yes|No)$/

function readGivenName(text: string): string | null {
  const leadIn = NAME_LEAD_IN.exec(text)
  if (leadIn !== null) {
    const rest = text.slice(leadIn.index + leadIn[0].length)
    const name = /^([A-Z][a-z]+(?: [A-Z][a-z]+)?)/.exec(rest)?.[1]
    if (name !== undefined && !NOT_A_NAME.test(name)) return name
  }
  const labelled = /\bname\s*[:-]\s*([A-Z][a-z]+(?: [A-Z][a-z]+)?)/.exec(text)?.[1]
  return labelled !== undefined && !NOT_A_NAME.test(labelled) ? labelled : null
}
