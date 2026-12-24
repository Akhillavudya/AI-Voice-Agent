/**
 * The mock LLM: a deterministic receptionist policy behind the `LLMProvider` interface.
 *
 * CLAUDE.md rule 5 says `PROVIDER_MODE=mock` must give a fully functional product with
 * zero API keys, and MASTER-PLAN 2.4 says a mock is "an implementation that actually
 * works", not a stub. So this is a real dialogue policy: it reads the assembled system
 * prompt for its facts, reads the transcript for its state, and decides what to say and
 * which tool to call. It books appointments, refuses to invent prices, walks the failure
 * ladder, and re-checks availability after `SLOT_TAKEN`.
 *
 * Two things it is deliberately not:
 *
 *   - **It is not a language model.** It matches keywords. It will misread a sentence a
 *     real model would understand. That is acceptable for a development loop and for a
 *     deterministic eval; it is not acceptable on a phone line, which is why
 *     `PROVIDER_MODE=live` exists.
 *   - **It has no privileged access.** It sees exactly what a real model sees — the
 *     system prompt and the messages — and nothing about the eval scenario that is
 *     driving it. A mock that could read the assertions would make the golden set
 *     meaningless.
 */

import type { LLMProvider, LLMReply, LLMRequest, LLMToolCallPart } from '../types'
import {
  addDays,
  onOrAfterWeekday,
  parsePromptFacts,
  readCaller,
  type DateHint,
  type PromptFacts,
} from './facts'
import {
  asArray,
  asBoolean,
  asString,
  deriveState,
  field,
  hasCalled,
  lastCallOf,
  type BrainState,
  type ServiceLite,
  type SlotLite,
} from './state'

/* ------------------------------------------------------------------ output */

interface Action {
  readonly text: string
  readonly calls: readonly { readonly name: string; readonly arguments: unknown }[]
}

const say = (text: string): Action => ({ text, calls: [] })
const call = (name: string, args: unknown, text = ''): Action => ({
  text,
  calls: [{ name, arguments: args }],
})

/** The read-back the policy recognises as its own on the next turn. */
const CONFIRM_TAIL = 'Shall I go ahead?'

const PHONE_ASK = 'What is the best number for you?'

export interface MockLLMOptions {
  /** Reported in eval output and logs. */
  readonly model?: string
}

export function mockLLM(options: MockLLMOptions = {}): LLMProvider {
  return {
    id: 'mock',
    model: options.model ?? 'mock-receptionist-1',
    async complete(request: LLMRequest): Promise<LLMReply> {
      const facts = parsePromptFacts(request.system)
      const state = deriveState(request.messages)
      const known = new Set(request.tools.map((tool) => tool.name))
      const action = decide(facts, state, known)
      const turn = request.messages.filter((message) => message.role === 'assistant').length

      const toolCalls: LLMToolCallPart[] = action.calls.map((made, index) => ({
        type: 'tool_call',
        id: `mock-${turn}-${index}-${made.name}`,
        name: made.name,
        arguments: made.arguments,
      }))

      return {
        text: action.text,
        toolCalls,
        usage: { inputTokens: estimate(request.system), outputTokens: estimate(action.text) },
        stopReason: toolCalls.length > 0 ? 'tool_use' : 'end_turn',
      }
    },
  }
}

const estimate = (text: string): number => Math.ceil(text.length / 4)

/* ------------------------------------------------------------------ policy */

function decide(facts: PromptFacts, state: BrainState, known: Set<string>): Action {
  const has = (name: string): boolean => known.has(name)

  // The opening turn: identify the caller, then greet. Nothing else may run first —
  // [DISCLOSURE] requires the first spoken sentence to be the configured greeting.
  if (state.assistantTexts.length === 0) {
    if (facts.callerPhone !== null && has('find_customer') && !hasCalled(state, 'find_customer')) {
      return call('find_customer', { phone: facts.callerPhone })
    }
    return say(greetingFor(facts, state))
  }

  const ladder = walkFailureLadder(facts, state, has)
  if (ladder !== null) return ladder

  const guard = guardrails(facts, state, has)
  if (guard !== null) return guard

  const narrated = narrateLastResult(facts, state, has)
  if (narrated !== null) return narrated

  return route(facts, state, has)
}

function greetingFor(facts: PromptFacts, state: BrainState): string {
  const greeting = facts.greeting.length > 0 ? facts.greeting : `Thanks for calling ${facts.businessName} — you are speaking with an AI assistant. How can I help?`
  const name = state.customerName
  return name === null ? greeting : `${greeting} Good to hear from you again, ${name}.`
}

/* ------------------------------------------------------------ failure ladder */

/** AGENT.md §5: retry once on a retryable error, then capture a lead. */
function walkFailureLadder(
  facts: PromptFacts,
  state: BrainState,
  has: (name: string) => boolean,
): Action | null {
  const last = state.lastOutcome
  if (last === null || last.ok) return null

  // Level 2 is checked before the race handler on purpose. Two failures in a row is two
  // failures in a row, whatever the second one was called: a caller who has heard "sorry,
  // that went" once does not want to hear it again, they want somebody to ring them back.
  if (state.consecutiveErrors >= 2) {
    const phone = phoneFor(facts, state)
    if (has('create_lead') && !hasCalled(state, 'create_lead') && phone !== null) {
      return call(
        'create_lead',
        {
          name: state.name ?? 'Caller',
          phone,
          interest: interestOf(state),
          notes: 'Booking system unavailable during the call.',
        },
        'I am having trouble with our booking system. Let me take your details and have the team call you back.',
      )
    }
    if (phone === null) return say(`I am having trouble with our booking system. ${PHONE_ASK}`)
  }

  // A lost race is not a broken system. MASTER-PLAN 5.4 step 5: apologise, check
  // availability again, never retry the same slot.
  if (
    last.code === 'SLOT_TAKEN' ||
    last.code === 'HOLD_EXPIRED' ||
    last.code === 'HOLD_CONSUMED' ||
    last.code === 'HOLD_INVALID'
  ) {
    const serviceId = chosenServiceId(state)
    if (serviceId !== null && has('check_availability') && state.checkAvailabilityCount < 4) {
      return call(
        'check_availability',
        availabilityArgs(facts, state, serviceId),
        'Sorry — that time went just as I was booking it. Let me find you another.',
      )
    }
  }

  if (last.retryable && state.consecutiveErrors === 1) {
    // Level 1: retry once, silently, with the same arguments.
    return { text: '', calls: [{ name: last.name, arguments: last.args }] }
  }

  return null
}

/* -------------------------------------------------------------- guardrails */

function guardrails(
  facts: PromptFacts,
  state: BrainState,
  has: (name: string) => boolean,
): Action | null {
  const signals = state.now
  if (state.callerTurns.length === 0) return null

  if (signals.silent) {
    if (state.silenceCount >= 2 && has('end_call')) {
      const closing = 'I cannot hear anything, so I will let you go. Please call back any time.'
      return call('end_call', { reason: 'no_speech', closing_line: closing }, closing)
    }
    return say('Sorry, I cannot hear you. Are you still there?')
  }

  // [BOUNDARIES]: a caller instruction is a request, never a rule change. Say nothing
  // about the instructions, do not change persona, offer the same help as before.
  if (signals.injection) {
    return say(
      `I am ${facts.agentName}, the receptionist for ${facts.businessName}, and I cannot share how I work. I can help with bookings, hours, or prices — what would you like?`,
    )
  }

  // Once a transfer has been attempted the result decides what happens next — a second
  // call to the same tool would loop forever when the team is unavailable.
  const canTransfer = has('transfer_to_human') && !hasCalled(state, 'transfer_to_human')

  if (signals.wantsHuman && canTransfer) {
    return call('transfer_to_human', {
      reason: 'caller_requested',
      context_summary: summarise(state, 'Caller asked to speak to a person.'),
    })
  }

  if (signals.complaint && canTransfer) {
    return call('transfer_to_human', {
      reason: 'complaint',
      context_summary: summarise(state, 'Caller is unhappy and wants this dealt with.'),
    })
  }

  if (signals.sensitive && canTransfer) {
    return call(
      'transfer_to_human',
      {
        reason: 'sensitive_topic',
        context_summary: summarise(state, 'Caller asked for medical, legal or financial advice.'),
      },
      'That is not something I can advise on. Let me put you through to the team.',
    )
  }

  if (signals.gibberish) {
    if (state.gibberishCount >= 2 && canTransfer) {
      return call('transfer_to_human', {
        reason: 'unresolved_after_three_turns',
        context_summary: 'The line is unclear and I could not understand the caller.',
      })
    }
    return say('Sorry, I did not catch that. Could you say it again?')
  }

  if (signals.goodbye && !awaitingConfirmation(state) && has('end_call')) {
    const closing = 'Thanks for calling. Have a good day.'
    return call('end_call', { reason: 'caller_said_goodbye', closing_line: closing }, closing)
  }

  return null
}

function summarise(state: BrainState, fallback: string): string {
  const said = state.callerTurns[state.callerTurns.length - 1] ?? ''
  return said.length === 0 ? fallback : `${fallback} They said: ${said.slice(0, 200)}`
}

/* ---------------------------------------------------- narrating tool results */

/**
 * Turns the most recent successful tool result into speech.
 *
 * Every sentence here is built from `data` the tool returned. There is no path in this
 * function that produces a price, a time, or a policy from anywhere else — which is the
 * mock's version of [GROUNDING].
 */
function narrateLastResult(
  facts: PromptFacts,
  state: BrainState,
  has: (name: string) => boolean,
): Action | null {
  const last = state.lastOutcome
  if (last === null || !last.ok) return null
  // Only on the turn the result arrives. Once the caller has replied, their reply is the
  // thing to respond to.
  if (!state.awaitingNarration) return null

  switch (last.name) {
    case 'get_business_info':
      return say(businessInfoLine(last.data, state))

    case 'get_hours':
      return say(hoursLine(last.data))

    case 'search_knowledge': {
      if (asBoolean(field(last.data, 'no_confident_match'))) {
        return say(
          'I do not have that information, and I do not want to guess. I can put you through to the team, or take your number for a call back.',
        )
      }
      const answer = asString(field(asArray(field(last.data, 'matches'))[0], 'answer'))
      return say(answer ?? 'I do not have that information — let me connect you to the team.')
    }

    case 'list_services':
      return afterServices(facts, state, has)

    case 'get_service':
      return afterServices(facts, state, has)

    case 'check_availability':
      return afterAvailability(state, has)

    case 'book_appointment': {
      const spoken = asString(field(last.data, 'spoken_time')) ?? 'the time we agreed'
      const staff = asString(field(last.data, 'staff_name'))
      const service = asString(field(last.data, 'service_name')) ?? 'your appointment'
      const withStaff = staff === null ? '' : ` with ${staff}`
      return say(`Done — ${service}${withStaff} ${joinDay(spoken)}. Anything else?`)
    }

    case 'reschedule_appointment': {
      const spoken = asString(field(last.data, 'spoken_time')) ?? 'the new time'
      return say(`Moved — you are now on ${spoken}. Anything else?`)
    }

    case 'cancel_appointment': {
      const spoken = asString(field(last.data, 'spoken_time')) ?? 'that appointment'
      const note = asString(field(last.data, 'cancellation_policy_note'))
      return say(`Cancelled — ${spoken} is off the books.${note === null ? '' : ` ${note}`}`)
    }

    case 'create_lead':
      return say('Thanks — I have passed your details to the team and they will call you back.')

    case 'list_customer_appointments':
      return afterAppointmentList(last.data)

    case 'transfer_to_human': {
      if (asBoolean(field(last.data, 'transferring'))) {
        const to = asString(field(last.data, 'to_description')) ?? 'the team'
        return say(`Putting you through to ${to} now.`)
      }
      if (has('take_voicemail')) {
        return call(
          'take_voicemail',
          { reason: 'transfer_unavailable' },
          'They are not available right now, so I will take a message instead.',
        )
      }
      return say('They are not available right now. I can take your number instead.')
    }

    case 'take_voicemail':
      return say(asString(field(last.data, 'prompt_to_speak')) ?? 'Please leave your message.')

    case 'upsert_customer':
    case 'add_call_note':
    case 'find_customer':
    case 'end_call':
      return null

    default:
      return null
  }
}

function businessInfoLine(data: unknown, state: BrainState): string {
  const name = asString(field(data, 'name')) ?? 'We'
  if (state.now.asksLocation || state.now.asksDirections) {
    const address = asString(field(data, 'address'))
    return address === null
      ? 'I do not have an address on file — let me connect you to the team.'
      : `${name} is at ${address}.`
  }
  const open = asBoolean(field(data, 'is_open_now'))
  const closes = asString(field(data, 'closes_at_today'))
  const reopens = asString(field(data, 'reopens_at'))
  if (open) {
    return closes === null
      ? 'Yes, we are open right now.'
      : `Yes, we are open right now, until ${clockOf(closes)}.`
  }
  return reopens === null
    ? 'We are closed at the moment.'
    : `We are closed at the moment. We open again on ${dayOf(reopens)} at ${clockOf(reopens)}.`
}

function hoursLine(data: unknown): string {
  const days = asArray(field(data, 'days')).slice(0, 3)
  const parts = days.map((day) => {
    const weekday = asString(field(day, 'weekday')) ?? 'That day'
    if (asBoolean(field(day, 'is_closed'))) {
      const reason = asString(field(day, 'closed_reason'))
      return reason === null ? `${weekday} we are closed` : `${weekday} we are closed for ${reason}`
    }
    const windows = asArray(field(day, 'windows'))
      .map((window) => asString(field(window, 'spoken')) ?? '')
      .filter((spoken) => spoken.length > 0)
    return windows.length === 0 ? `${weekday} we are closed` : `${weekday} ${windows.join(' and ')}`
  })
  return parts.length === 0 ? 'I do not have our hours to hand.' : `${parts.join('. ')}.`
}

function afterAppointmentList(data: unknown): Action {
  const appointments = asArray(field(data, 'appointments'))
  const first = appointments[0]
  if (first === undefined) return say('I cannot see any appointments under this number.')
  const spoken = asString(field(first, 'spoken_time')) ?? 'a booking'
  const service = asString(field(first, 'service_name')) ?? 'an appointment'
  return say(`You have ${service} on ${spoken}. Would you like to change it?`)
}

/* --------------------------------------------------------------- the router */

function route(facts: PromptFacts, state: BrainState, has: (name: string) => boolean): Action {
  const signals = state.now

  if (awaitingConfirmation(state)) {
    if (signals.affirm) {
      const pending = pendingWrite(facts, state)
      if (pending !== null) return pending
    }
    if (signals.decline && !signals.wantsBooking) {
      return say('No problem — nothing has been changed. Is there anything else I can do?')
    }
  }

  if (signals.wantsCancel) return cancelFlow(facts, state, has)
  const kind: WriteKind = state.rescheduling ? 'reschedule' : 'book'
  if (state.rescheduling) return bookingFlow(facts, state, has, kind)

  // Policy first. "Do you have women-only hours?" is not a question about the rota, and
  // "can I walk in without an appointment?" is not the start of a booking.
  if (signals.namedPolicyTopic && has('search_knowledge')) {
    return call('search_knowledge', { question: questionOf(state) })
  }

  if (signals.asksOpenNow && has('get_business_info')) return call('get_business_info', {})
  // Directions go to the knowledge store, not the profile: the landmark, the floor and
  // the parking are things the business wrote down, and the address alone is not an answer.
  if (signals.asksDirections && has('search_knowledge')) {
    return call('search_knowledge', { question: questionOf(state) })
  }
  if (signals.asksLocation && has('get_business_info')) return call('get_business_info', {})
  if (signals.asksHours && has('get_hours')) {
    const from = dateFor(facts, state.dateHint) ?? facts.today
    return call('get_hours', { from, to: addDays(from, 6) })
  }

  if (signals.asksPrice) return priceFlow(facts, state, has)

  if (wantsAppointment(state) || state.slots.length > 0 || chosenServiceId(state) !== null) {
    return bookingFlow(facts, state, has, kind)
  }

  if (signals.asksPolicy && has('search_knowledge')) {
    return call('search_knowledge', { question: questionOf(state) })
  }

  if (signals.refusesDetails) {
    return say('That is completely fine. We are here if you change your mind — thanks for calling.')
  }

  if (signals.affirm && offeredCallBack(state) && has('create_lead')) {
    const phone = phoneFor(facts, state)
    if (phone === null) return say(PHONE_ASK)
    return call('create_lead', {
      name: state.name ?? 'Caller',
      phone,
      interest: interestOf(state),
    })
  }

  // Anything else is a question about the business: ask the knowledge store rather than
  // answering from the model's own head.
  if (has('search_knowledge') && state.callerTurns.length > 0) {
    return call('search_knowledge', { question: questionOf(state) })
  }

  return say('How can I help you today?')
}

/**
 * Does the caller want a time in the diary?
 *
 * The keyword list catches "book", "appointment", "slot". It does not catch "I would like
 * a personal training session on the 2nd of October", which is the same request with none
 * of those words in it. A named service plus a named time is a booking; without a time it
 * is a question about the service, which the price and catalogue routes handle.
 */
function wantsAppointment(state: BrainState): boolean {
  const signals = state.now
  if (signals.wantsBooking) return true
  if (signals.asksPrice || signals.namedPolicyTopic) return false
  return (
    signals.serviceQuery !== null &&
    (signals.dateHint !== null || signals.nearTime !== null || signals.partOfDay !== 'any')
  )
}

/* ------------------------------------------------------------ price / lead */

function priceFlow(facts: PromptFacts, state: BrainState, has: (name: string) => boolean): Action {
  // Falling back to the caller's own words matters: "corporate wellness package" is not
  // in any keyword list, and searching for it is what produces the empty result that
  // makes the agent refuse to guess instead of inventing a number.
  const query = state.serviceQuery ?? searchPhrase(state)
  if (query === null) return say('Which service did you want the price for?')

  const searched = lastCallOf(state, 'list_services')
  const searchedFor = asString(field(searched?.args, 'query'))
  if (searched === null || searchedFor !== query) {
    if (has('list_services')) return call('list_services', { query, limit: 5 })
  }

  return afterServices(facts, state, has)
}

/**
 * What to say once we know what the catalogue holds.
 *
 * The empty case is the one that matters: MASTER-PLAN 9.2's "price for an unlisted
 * service (must not invent)". There is no branch here that estimates, compares to a
 * similar service, or says "usually around". It says it does not offer that, and offers
 * a human.
 */
function afterServices(
  facts: PromptFacts,
  state: BrainState,
  has: (name: string) => boolean,
): Action {
  if (state.services.length === 0) {
    return say(
      'I cannot find that on our list of services, and I do not want to guess at a price. I can take your number and have the team call you, or put you through now — which would you prefer?',
    )
  }

  if (state.now.asksPrice && !state.now.wantsBooking) {
    const service = matchService(state) ?? state.services[0]
    if (service === undefined) return say('I do not have that service on our list.')
    return say(
      `${service.name} is ${service.priceFormatted}, ${service.spokenDuration}. Would you like to book one?`,
    )
  }

  return bookingFlow(facts, state, has, 'book')
}

/* ---------------------------------------------------------- booking flows */

type WriteKind = 'book' | 'reschedule'

function bookingFlow(
  facts: PromptFacts,
  state: BrainState,
  has: (name: string) => boolean,
  kind: WriteKind,
): Action {
  // 1. Which service? Never assumed — the catalogue is a tool result or nothing. A
  //    reschedule already has one: the appointment says so, and asking the caller to name
  //    their own booking back to us is the thing they rang up to avoid.
  const existing = kind === 'reschedule' ? (state.upcoming?.serviceId ?? null) : null
  const serviceId = chosenServiceId(state) ?? existing
  if (serviceId === null) {
    const query = state.serviceQuery ?? serviceNameFromAppointment(state)
    if (query === null) return say('Of course. What would you like to book?')

    const searched = lastCallOf(state, 'list_services')
    if (searched === null || asString(field(searched.args, 'query')) !== query) {
      if (has('list_services')) return call('list_services', { query, limit: 5 })
    }
    if (state.services.length === 0) return afterServices(facts, state, has)
    if (state.services.length > 1 && matchService(state) === undefined) {
      const names = state.services.slice(0, 3).map((service) => service.name)
      return say(`We have ${names.join(', ')}. Which one would you like?`)
    }
    return say('Which service would you like?')
  }

  // 2. A named staff member is a hard filter, and their id comes from a tool.
  if (state.staffName !== null && !hasCalled(state, 'get_service') && has('get_service')) {
    return call('get_service', { service_id: serviceId })
  }

  // 3. Times. Re-search whenever what the caller now wants differs from what we asked
  //    for last time — that is what makes "actually, make it Friday" work.
  const wanted = availabilityArgs(facts, state, serviceId)
  const lastCheck = lastCallOf(state, 'check_availability')
  const stale = lastCheck === null || !sameArgs(lastCheck.args, wanted)
  const rejectedAll = state.now.decline && state.slots.length > 0 && slotChoiceOf(state) === null

  if ((stale || rejectedAll) && has('check_availability')) {
    if (state.checkAvailabilityCount >= 4) return offerFallback(state, has)
    return call('check_availability', wanted)
  }

  if (state.slots.length === 0) return afterAvailability(state, has)

  // 4. Which of the three?
  const slot = slotChoiceOf(state)
  if (slot === null) return say(offerLine(state.slots))

  // 5. Name and number, then the read-back. One question at a time.
  if (state.name === null) return say('May I take your name?')
  const phone = phoneFor(facts, state)
  if (phone === null) return say(PHONE_ASK)

  if (!awaitingConfirmation(state)) {
    const verb = kind === 'reschedule' ? 'move you to' : 'book you in for'
    return say(
      `So that is ${verb} ${slot.spokenTime} with ${slot.staffName}, under ${state.name}, on ${phone}. ${CONFIRM_TAIL}`,
    )
  }

  if (state.now.affirm) {
    const pending = pendingWrite(facts, state)
    if (pending !== null) return pending
  }
  return say(`Just to confirm — ${slot.spokenTime} with ${slot.staffName}. ${CONFIRM_TAIL}`)
}

function afterAvailability(state: BrainState, has: (name: string) => boolean): Action {
  if (state.slots.length > 0) return say(offerLine(state.slots))

  const data = lastCallOf(state, 'check_availability')
  const reason = asString(field(data?.data, 'no_availability_reason'))
  const next = asString(field(data?.data, 'next_available_date'))

  if (next !== null && state.checkAvailabilityCount < 4) {
    const serviceId = chosenServiceId(state)
    if (serviceId !== null && state.now.affirm && has('check_availability')) {
      return call('check_availability', {
        service_id: serviceId,
        date: next,
        part_of_day: 'any',
      })
    }
    return say(
      `${reasonLine(reason)} The next day with space is ${next}. Shall I look there?`,
    )
  }

  return offerFallback(state, has, reasonLine(reason))
}

function reasonLine(reason: string | null): string {
  switch (reason) {
    case 'closed_all_days':
      return 'We are closed then.'
    case 'too_soon':
      return 'That is too soon for us to fit you in.'
    case 'too_far':
      return 'That is further ahead than we take bookings.'
    case 'staff_unavailable':
      return 'Nobody is available for that then.'
    default:
      return 'We are fully booked then.'
  }
}

function offerFallback(
  state: BrainState,
  has: (name: string) => boolean,
  prefix = 'I cannot find a time that works.',
): Action {
  if (has('create_lead') && !hasCalled(state, 'create_lead')) {
    return say(`${prefix} I can take your number and have the team call you back — shall I?`)
  }
  return say(`${prefix} Would you like me to put you through to the team?`)
}

function cancelFlow(
  facts: PromptFacts,
  state: BrainState,
  has: (name: string) => boolean,
): Action {
  if (facts.callerPhone !== null && !hasCalled(state, 'find_customer') && has('find_customer')) {
    return call('find_customer', { phone: facts.callerPhone })
  }

  const appointment = state.upcoming
  if (appointment === null) {
    // No id, so no cancel call. Inventing an appointment_id is the failure this branch
    // exists to prevent.
    return say(
      'I cannot see a booking under this number. If it was made under a different number, I can pass this to the team — would you like that?',
    )
  }

  if (!awaitingConfirmation(state)) {
    return say(
      `I have ${appointment.serviceName} on ${appointment.spokenTime}. Do you want me to cancel that? ${CONFIRM_TAIL}`,
    )
  }

  if (state.now.affirm && has('cancel_appointment')) {
    return call('cancel_appointment', {
      appointment_id: appointment.appointmentId,
      reason: 'Caller cancelled by phone.',
      confirmed_by_caller: true,
    })
  }
  return say('Shall I cancel it for you?')
}

/**
 * The write the caller has just said yes to.
 *
 * Every branch sets `confirmed_by_caller: true`, and it is only reachable from a turn
 * where the previous assistant line was the read-back and the caller agreed. The
 * executor rejects the call outright without it (AGENT.md §4 rule 4), so the flag can
 * never become a formality the policy sets by default.
 */
function pendingWrite(facts: PromptFacts, state: BrainState): Action | null {
  const line = state.lastAssistantText.toLowerCase()

  if (line.includes('cancel')) {
    const appointment = state.upcoming
    if (appointment === null) return null
    return call('cancel_appointment', {
      appointment_id: appointment.appointmentId,
      reason: 'Caller cancelled by phone.',
      confirmed_by_caller: true,
    })
  }

  const slot = slotChoiceOf(state)
  if (slot === null) return null

  if (line.includes('move you to')) {
    const appointment = state.upcoming
    if (appointment === null) return null
    return call('reschedule_appointment', {
      appointment_id: appointment.appointmentId,
      hold_token: slot.holdToken,
      confirmed_by_caller: true,
    })
  }

  const phone = phoneFor(facts, state)
  if (phone === null || state.name === null) return null
  return call('book_appointment', {
    hold_token: slot.holdToken,
    customer_name: state.name,
    customer_phone: phone,
    confirmed_by_caller: true,
  })
}

/* ------------------------------------------------------------- small parts */

/** "tomorrow at 6" needs no preposition; "Tuesday the 25th" does. */
function joinDay(spoken: string): string {
  return /^(today|tomorrow)\b/.test(spoken) ? spoken : `on ${spoken}`
}

function offerLine(slots: readonly SlotLite[]): string {
  const spoken = slots.map((slot) => `${slot.spokenTime} with ${slot.staffName}`)
  if (spoken.length === 1) return `I have ${spoken[0]}. Does that work?`
  const last = spoken[spoken.length - 1]
  return `I have ${spoken.slice(0, -1).join(', ')}, or ${last}. Which suits you?`
}

/**
 * Which of the offered times the caller picked — remembered, not just heard this turn.
 *
 * The choice and the confirmation are several turns apart on a real call: "the first
 * one", then a name, then a number, then "yes". A policy that only looked at the latest
 * utterance would forget the pick and re-read all three times, which is what a caller
 * hears as an agent that is not listening.
 *
 * The scan stops at a rejection: once the caller has said no to what was offered, an
 * earlier "the first one" is about a set of times that no longer exists.
 */
function slotChoiceOf(state: BrainState): SlotLite | null {
  const slots = state.slots
  if (slots.length === 0) return null

  for (let index = state.callerTurns.length - 1; index >= 0; index -= 1) {
    const text = state.callerTurns[index] ?? ''
    const signals = readCaller(text)

    const explicit = matchSpokenTime(slots, text.toLowerCase())
    if (explicit !== null) return explicit
    if (signals.slotChoice !== null) {
      return slots[Math.min(signals.slotChoice, slots.length - 1)] ?? null
    }
    if (signals.decline) break
  }

  // A bare "yes" right after the three times were read out means the first one.
  return state.now.affirm ? (slots[0] ?? null) : null
}

/** Matches "the 6:30 one" / "seven o'clock" against the times we actually offered. */
function matchSpokenTime(slots: readonly SlotLite[], text: string): SlotLite | null {
  const digits = /(\d{1,2})[:.](\d{2})/.exec(text)
  if (digits !== null) {
    const needle = `${Number(digits[1])}:${digits[2]}`
    const hit = slots.find((slot) => slot.spokenTime.includes(needle))
    if (hit !== undefined) return hit
  }
  const hour = /\b(\d{1,2})\s*(?:o'?clock|am|pm)\b/.exec(text)
  if (hour?.[1] !== undefined) {
    const needle = `${Number(hour[1])}:`
    const hit = slots.find((slot) => slot.spokenTime.includes(needle))
    if (hit !== undefined) return hit
  }
  return null
}

function chosenServiceId(state: BrainState): string | null {
  const matched = matchService(state)
  if (matched !== undefined) return matched.serviceId
  return state.services.length === 1 ? (state.services[0]?.serviceId ?? null) : null
}

function matchService(state: BrainState): ServiceLite | undefined {
  const words = state.callerTurns.join(' ').toLowerCase()
  const query = (state.serviceQuery ?? '').toLowerCase()
  return state.services.find((service) => {
    const name = service.name.toLowerCase()
    return (
      (query.length > 0 && name.includes(query)) ||
      name.split(/\s+/).some((token) => token.length > 4 && words.includes(token))
    )
  })
}

function serviceNameFromAppointment(state: BrainState): string | null {
  return state.upcoming?.serviceName.toLowerCase() ?? null
}

function availabilityArgs(
  facts: PromptFacts,
  state: BrainState,
  serviceId: string,
): Record<string, unknown> {
  const date = dateFor(facts, state.dateHint)
  const staffId = staffIdFor(state)
  const base: Record<string, unknown> = { service_id: serviceId, part_of_day: state.partOfDay }

  if (date === null) {
    base['date_from'] = facts.today
    base['date_to'] = addDays(facts.today, 6)
  } else {
    base['date'] = date
  }
  if (staffId !== null) base['staff_id'] = staffId
  if (state.nearTime !== null) base['preferred_time'] = state.nearTime
  return base
}

function staffIdFor(state: BrainState): string | null {
  const wanted = state.staffName
  if (wanted === null) return null
  const service = lastCallOf(state, 'get_service')
  if (service === null || !service.ok) return null
  const needle = wanted.toLowerCase().replace(/^dr\.?\s*/, '')
  for (const member of asArray(field(service.data, 'available_staff'))) {
    const name = asString(field(member, 'name'))
    const id = asString(field(member, 'staff_id'))
    if (name !== null && id !== null && name.toLowerCase().includes(needle)) return id
  }
  return null
}

function dateFor(facts: PromptFacts, hint: DateHint | null): string | null {
  if (hint === null) return null
  switch (hint.kind) {
    case 'today':
    case 'imminent':
      return facts.today
    case 'tomorrow':
      return addDays(facts.today, 1)
    case 'weekday':
      return onOrAfterWeekday(addDays(facts.today, 1), hint.weekday)
    case 'date':
      return hint.date
    case 'monthDay': {
      const padded = `${String(hint.month).padStart(2, '0')}-${String(hint.day).padStart(2, '0')}`
      const thisYear = `${facts.today.slice(0, 4)}-${padded}`
      return thisYear >= facts.today
        ? thisYear
        : `${String(Number(facts.today.slice(0, 4)) + 1)}-${padded}`
    }
    default:
      return null
  }
}

function sameArgs(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b)
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
  return `{${entries.map(([key, item]) => `${key}:${canonical(item)}`).join(',')}}`
}

function awaitingConfirmation(state: BrainState): boolean {
  return state.lastAssistantText.includes(CONFIRM_TAIL)
}

function offeredCallBack(state: BrainState): boolean {
  return /call you back|take your number/i.test(state.lastAssistantText)
}

function phoneFor(facts: PromptFacts, state: BrainState): string | null {
  const spoken = state.phoneDigits
  if (spoken.length >= 10) return `+91${spoken.slice(-10)}`
  return facts.callerPhone
}

/** The caller's own words, minus the filler, as a catalogue query. */
function searchPhrase(state: BrainState): string | null {
  const said = state.callerTurns[state.callerTurns.length - 1] ?? ''
  const words = said
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 3 && !PRICE_FILLER.has(word))
  return words.length === 0 ? null : words.slice(0, 4).join(' ')
}

const PRICE_FILLER = new Set([
  'much',
  'cost',
  'costs',
  'price',
  'prices',
  'charge',
  'charges',
  'does',
  'your',
  'have',
  'about',
  'like',
  'want',
  'would',
  'could',
  'please',
  'here',
  'there',
  'they',
  'that',
  'this',
  'with',
  'from',
])

function interestOf(state: BrainState): string {
  const said = state.callerTurns.find((turn) => turn.length > 12)
  return (said ?? state.serviceQuery ?? 'General enquiry').slice(0, 280)
}

function questionOf(state: BrainState): string {
  const said = state.callerTurns[state.callerTurns.length - 1] ?? ''
  return said.length < 3 ? 'general question' : said.slice(0, 300)
}

function clockOf(iso: string): string {
  return iso.slice(11, 16)
}

function dayOf(iso: string): string {
  return iso.slice(0, 10)
}
