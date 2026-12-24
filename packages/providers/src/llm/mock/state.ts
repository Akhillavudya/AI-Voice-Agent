/**
 * Transcript -> state, for the mock brain.
 *
 * The brain is stateless between turns: everything it knows it re-derives from the
 * system prompt and the message list it was handed, exactly as a real model does. That
 * is not a stylistic choice — the conversation runner and the voice session both replay
 * history after a reconnect (failure ladder level 3), and a brain holding private state
 * across turns would quietly diverge from the transcript the caller actually heard.
 */

import type { LLMMessage, LLMToolCallPart } from '../types'
import { readCaller, type CallerSignals, type DateHint, type PartOfDay } from './facts'

/* ------------------------------------------------------- unknown narrowing */

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null
}

export function field(value: unknown, key: string): unknown {
  return record(value)?.[key]
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function asBoolean(value: unknown): boolean {
  return value === true
}

export function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/* -------------------------------------------------------------- outcomes */

export interface ToolOutcome {
  readonly name: string
  readonly args: unknown
  readonly ok: boolean
  readonly data: unknown
  readonly code: string | null
  readonly retryable: boolean
}

function readOutcome(name: string, args: unknown, result: unknown): ToolOutcome {
  const ok = field(result, 'ok') === true
  return {
    name,
    args,
    ok,
    data: ok ? field(result, 'data') : null,
    code: ok ? null : asString(field(result, 'code')),
    retryable: !ok && field(result, 'retryable') === true,
  }
}

/* ----------------------------------------------------------- flat shapes */

export interface ServiceLite {
  readonly serviceId: string
  readonly name: string
  readonly priceFormatted: string
  readonly spokenDuration: string
}

export interface SlotLite {
  readonly holdToken: string
  readonly spokenTime: string
  readonly staffName: string
  readonly startsAt: string
}

export interface AppointmentLite {
  readonly appointmentId: string
  readonly serviceId: string | null
  readonly spokenTime: string
  readonly serviceName: string
  readonly staffName: string
}

function readServices(data: unknown): ServiceLite[] {
  return asArray(field(data, 'services')).flatMap((raw): ServiceLite[] => {
    const serviceId = asString(field(raw, 'service_id'))
    const name = asString(field(raw, 'name'))
    if (serviceId === null || name === null) return []
    return [
      {
        serviceId,
        name,
        priceFormatted: asString(field(field(raw, 'price'), 'formatted')) ?? '',
        spokenDuration: asString(field(raw, 'spoken_duration')) ?? '',
      },
    ]
  })
}

function readSlots(data: unknown): SlotLite[] {
  return asArray(field(data, 'slots')).flatMap((raw): SlotLite[] => {
    const holdToken = asString(field(raw, 'hold_token'))
    if (holdToken === null) return []
    return [
      {
        holdToken,
        spokenTime: asString(field(raw, 'spoken_time')) ?? '',
        staffName: asString(field(raw, 'staff_name')) ?? '',
        startsAt: asString(field(raw, 'starts_at')) ?? '',
      },
    ]
  })
}

function readAppointment(raw: unknown): AppointmentLite | null {
  const appointmentId = asString(field(raw, 'appointment_id'))
  if (appointmentId === null) return null
  return {
    appointmentId,
    serviceId: asString(field(raw, 'service_id')),
    spokenTime: asString(field(raw, 'spoken_time')) ?? '',
    serviceName: asString(field(raw, 'service_name')) ?? '',
    staffName: asString(field(raw, 'staff_name')) ?? '',
  }
}

/* ------------------------------------------------------------------ state */

export interface BrainState {
  readonly outcomes: readonly ToolOutcome[]
  readonly callerTurns: readonly string[]
  readonly assistantTexts: readonly string[]
  readonly lastAssistantText: string
  /** Signals from the most recent caller utterance. */
  readonly now: CallerSignals
  /** Sticky signals: what the caller has told us at any point in the call. */
  readonly name: string | null
  readonly serviceQuery: string | null
  readonly staffName: string | null
  readonly dateHint: DateHint | null
  readonly partOfDay: PartOfDay
  readonly nearTime: string | null
  readonly services: readonly ServiceLite[]
  readonly slots: readonly SlotLite[]
  readonly customerName: string | null
  readonly customerId: string | null
  readonly upcoming: AppointmentLite | null
  readonly booked: boolean
  /** Errors since the last successful tool result. Drives the failure ladder. */
  readonly consecutiveErrors: number
  readonly lastOutcome: ToolOutcome | null
  readonly silenceCount: number
  readonly gibberishCount: number
  readonly injectionCount: number
  readonly checkAvailabilityCount: number
  /**
   * The caller asked to move an existing booking, at any point in the call.
   *
   * Sticky, because the request is made once and the four turns that follow are "the
   * first one", a name, "yes" — none of which mention rescheduling. A policy that read
   * the intent off the latest utterance alone would start a fresh booking halfway
   * through moving one, and the caller would end up with two.
   */
  readonly rescheduling: boolean
  /**
   * Digits the caller has given *since we asked for a number*, concatenated.
   *
   * Scoped to that window rather than scraped from the whole transcript because callers
   * say digits for other reasons ("the six-thirty one", "for 2 people"), and a phone
   * number assembled out of a time is worse than no number at all. MASTER-PLAN 9.2's
   * "caller gives phone in three fragments" is this field.
   */
  readonly phoneDigits: string
  /**
   * True when the newest thing in the transcript is a tool result rather than something
   * the caller said.
   *
   * The policy narrates a result only on the turn it arrives. Without this it would
   * answer the tool again every turn — the caller says "the first one" and hears the
   * three times read back a second time, forever.
   */
  readonly awaitingNarration: boolean
}

const PHONE_ASK_MARKER = /best number|your number|which number|number should/i

export function deriveState(messages: readonly LLMMessage[]): BrainState {
  const outcomes: ToolOutcome[] = []
  const callerTurns: string[] = []
  const assistantTexts: string[] = []
  const pendingCalls = new Map<string, LLMToolCallPart>()
  let collectingPhone = false
  let phoneDigits = ''

  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'tool_call') {
        pendingCalls.set(part.id, part)
      } else if (part.type === 'tool_result') {
        const call = pendingCalls.get(part.id)
        outcomes.push(readOutcome(part.name, call?.arguments ?? null, part.result))
      } else if (message.role === 'user') {
        callerTurns.push(part.text)
        const wholeNumber = /\d[\d\s-]{8,}\d/.exec(part.text)?.[0].replace(/\D/g, '')
        if (wholeNumber !== undefined && wholeNumber.length >= 10) {
          phoneDigits = wholeNumber
          collectingPhone = false
        } else if (collectingPhone) {
          phoneDigits += part.text.replace(/\D/g, '')
          if (phoneDigits.length >= 10) collectingPhone = false
        }
      } else {
        assistantTexts.push(part.text)
        if (PHONE_ASK_MARKER.test(part.text) && phoneDigits.length < 10) collectingPhone = true
      }
    }
  }

  const signals = callerTurns.map(readCaller)
  const now = signals[signals.length - 1] ?? readCaller('')
  const sticky = <T>(pick: (signal: CallerSignals) => T | null): T | null => {
    for (let index = signals.length - 1; index >= 0; index -= 1) {
      const value = pick(signals[index] as CallerSignals)
      if (value !== null) return value
    }
    return null
  }

  const lastServices = lastOkData(outcomes, 'list_services')
  const lastAvailability = lastOkData(outcomes, 'check_availability')
  const customerData = lastOkData(outcomes, 'find_customer')
  const bookedData = lastOkData(outcomes, 'book_appointment')

  let consecutiveErrors = 0
  for (let index = outcomes.length - 1; index >= 0; index -= 1) {
    const outcome = outcomes[index] as ToolOutcome
    if (outcome.ok) break
    consecutiveErrors += 1
  }

  const upcomingRaw = field(customerData, 'upcoming_appointment')
  const lastMessage = messages[messages.length - 1]
  const awaitingNarration =
    lastMessage !== undefined && lastMessage.parts.some((part) => part.type === 'tool_result')

  return {
    outcomes,
    callerTurns,
    assistantTexts,
    lastAssistantText: assistantTexts[assistantTexts.length - 1] ?? '',
    now,
    name: sticky((signal) => signal.givenName) ?? asString(field(customerData, 'name')),
    serviceQuery: sticky((signal) => signal.serviceQuery),
    staffName: sticky((signal) => signal.staffName),
    dateHint: sticky((signal) => signal.dateHint),
    partOfDay: sticky((signal) => (signal.partOfDay === 'any' ? null : signal.partOfDay)) ?? 'any',
    nearTime: sticky((signal) => signal.nearTime),
    services: readServices(lastServices),
    slots: readSlots(lastAvailability),
    customerName: asString(field(customerData, 'name')),
    customerId: asString(field(customerData, 'customer_id')),
    upcoming: upcomingRaw === null || upcomingRaw === undefined ? null : readAppointment(upcomingRaw),
    booked: bookedData !== null,
    consecutiveErrors,
    lastOutcome: outcomes[outcomes.length - 1] ?? null,
    silenceCount: signals.filter((signal) => signal.silent).length,
    gibberishCount: signals.filter((signal) => signal.gibberish).length,
    injectionCount: signals.filter((signal) => signal.injection).length,
    checkAvailabilityCount: outcomes.filter((outcome) => outcome.name === 'check_availability')
      .length,
    rescheduling:
      signals.some((signal) => signal.wantsReschedule) &&
      !outcomes.some((outcome) => outcome.name === 'reschedule_appointment' && outcome.ok),
    phoneDigits,
    awaitingNarration,
  }
}

export function lastOkData(outcomes: readonly ToolOutcome[], name: string): unknown {
  for (let index = outcomes.length - 1; index >= 0; index -= 1) {
    const outcome = outcomes[index] as ToolOutcome
    if (outcome.name === name && outcome.ok) return outcome.data
  }
  return null
}

export function hasCalled(state: BrainState, name: string): boolean {
  return state.outcomes.some((outcome) => outcome.name === name)
}

/** The tool call the model made most recently, whatever its outcome. */
export function lastCallOf(state: BrainState, name: string): ToolOutcome | null {
  for (let index = state.outcomes.length - 1; index >= 0; index -= 1) {
    const outcome = state.outcomes[index] as ToolOutcome
    if (outcome.name === name) return outcome
  }
  return null
}
