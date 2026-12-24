/**
 * The tool catalogue: name -> schemas, handler, and the description the model reads.
 *
 * The descriptions matter as much as the schemas. A model picks a tool from its
 * description, so each one says what the tool is *for* and, where it matters, what the
 * agent must do with the result — "never quote a price that did not come from here",
 * "call this again rather than retrying a taken slot". Rules that only live in the
 * system prompt are one summarisation away from being forgotten.
 */

import type { z } from 'zod'
import type { AgentDeps } from '../ports'
import type { ToolContext } from './context'
import type { ToolResult } from '../schemas/primitives'
import { toJsonSchema, type JsonSchema } from '../schemas/json-schema'
import * as schemas from '../schemas/tools'
import { CONFIRMING_TOOLS, TOOL_NAMES, type ToolName } from '../schemas/tools'
import { getBusinessInfo, getHours } from './handlers/info'
import { getService, listServices, searchKnowledge } from './handlers/catalog'
import { findCustomer, listCustomerAppointments, upsertCustomer } from './handlers/customers'
import {
  bookAppointment,
  cancelAppointment,
  checkAvailability,
  rescheduleAppointment,
} from './handlers/booking'
import { addCallNote, createLead } from './handlers/capture'
import { endCall, takeVoicemail, transferToHuman } from './handlers/control'

/** A handler receives validated args and an injected context. It never throws. */
export type ToolHandler = (
  deps: AgentDeps,
  ctx: ToolContext,
  args: never,
) => Promise<ToolResult<unknown>>

export interface ToolSpec {
  readonly name: ToolName
  readonly description: string
  readonly args: z.ZodTypeAny
  readonly result: z.ZodTypeAny
  readonly handler: ToolHandler
  /** True for the three writes that need a spoken yes first (rule 4). */
  readonly requiresConfirmation: boolean
  /** Tools that end the AI's turn on the call. The runner stops looping after these. */
  readonly terminal: boolean
}

function spec<A extends z.ZodTypeAny>(
  name: ToolName,
  description: string,
  args: A,
  result: z.ZodTypeAny,
  handler: (deps: AgentDeps, ctx: ToolContext, args: z.infer<A>) => Promise<ToolResult<unknown>>,
  options: { terminal?: boolean } = {},
): ToolSpec {
  return {
    name,
    description,
    args,
    result,
    handler: handler as ToolHandler,
    requiresConfirmation: CONFIRMING_TOOLS.includes(name),
    terminal: options.terminal ?? false,
  }
}

export const TOOL_SPECS: readonly ToolSpec[] = [
  spec(
    'get_business_info',
    'Name, address, public phone, website and whether the business is open right now. Use for "where are you" and "are you open".',
    schemas.getBusinessInfoArgs,
    schemas.getBusinessInfoResult,
    getBusinessInfo,
  ),
  spec(
    'get_hours',
    'Opening hours for a date range, with holidays and half-days already resolved. A day can have several windows (e.g. closed for lunch). Never state hours from memory.',
    schemas.getHoursArgs,
    schemas.getHoursResult,
    getHours,
  ),
  spec(
    'list_services',
    'Search the services this business offers, with prices and durations. The only source of a price. If a service is not in the results, the business does not offer it — say so, do not estimate.',
    schemas.listServicesArgs,
    schemas.listServicesResult,
    listServices,
  ),
  spec(
    'get_service',
    'One service in full, including which staff can perform it. Use to resolve a staff member the caller named before check_availability.',
    schemas.getServiceArgs,
    schemas.getServiceResult,
    getService,
  ),
  spec(
    'search_knowledge',
    'Search the business FAQ and policies. If no_confident_match is true, say you do not have that information and offer a human — do not answer from the low-scoring matches.',
    schemas.searchKnowledgeArgs,
    schemas.searchKnowledgeResult,
    searchKnowledge,
  ),
  spec(
    'find_customer',
    'Look a caller up by phone number, with their next appointment if any. Call once, early. found:false means a new caller, which is normal.',
    schemas.findCustomerArgs,
    schemas.findCustomerResult,
    findCustomer,
  ),
  spec(
    'list_customer_appointments',
    'A customer\'s appointments. Use when the caller has more than one booking and you need to know which they mean.',
    schemas.listCustomerAppointmentsArgs,
    schemas.listCustomerAppointmentsResult,
    listCustomerAppointments,
  ),
  spec(
    'check_availability',
    'Free times for a service, at most three, each with a hold token that expires in two minutes. Offer all three. If the caller rejects them, call again with a different date or part of day — never invent a time.',
    schemas.checkAvailabilityArgs,
    schemas.checkAvailabilityResult,
    checkAvailability,
  ),
  spec(
    'book_appointment',
    'Book a held slot. Read the service, time, staff, name and number back to the caller and get an explicit yes first. On SLOT_TAKEN, apologise and call check_availability again — never retry the same hold token.',
    schemas.bookAppointmentArgs,
    schemas.bookAppointmentResult,
    bookAppointment,
  ),
  spec(
    'reschedule_appointment',
    'Move an existing appointment onto a freshly held slot. Requires an explicit yes from the caller first.',
    schemas.rescheduleAppointmentArgs,
    schemas.rescheduleAppointmentResult,
    rescheduleAppointment,
  ),
  spec(
    'cancel_appointment',
    'Cancel an appointment you have already identified. Requires an explicit yes. Never guess an appointment id.',
    schemas.cancelAppointmentArgs,
    schemas.cancelAppointmentResult,
    cancelAppointment,
  ),
  spec(
    'upsert_customer',
    'Record a caller\'s name or email against their number. Booking does this for you; use it when the caller is not booking.',
    schemas.upsertCustomerArgs,
    schemas.upsertCustomerResult,
    upsertCustomer,
  ),
  spec(
    'create_lead',
    'Capture a caller the AI could not serve: their name, number and what they wanted. Use when booking fails twice, when they want something not on the list, or when they ask for a call back.',
    schemas.createLeadArgs,
    schemas.createLeadResult,
    createLead,
  ),
  spec(
    'add_call_note',
    'Attach a note to this call for the team to read afterwards.',
    schemas.addCallNoteArgs,
    schemas.addCallNoteResult,
    addCallNote,
  ),
  spec(
    'transfer_to_human',
    'Hand the call to a person. Use on the first ask, for complaints, and for anything medical, legal or financial. If transferring is false, offer to take a message — do not promise a transfer that is not happening.',
    schemas.transferToHumanArgs,
    schemas.transferToHumanResult,
    transferToHuman,
    { terminal: true },
  ),
  spec(
    'take_voicemail',
    'Take a message when no one is available. Speak prompt_to_speak, then stop talking.',
    schemas.takeVoicemailArgs,
    schemas.takeVoicemailResult,
    takeVoicemail,
    { terminal: true },
  ),
  spec(
    'end_call',
    'End the call. Use when the caller says goodbye, when there is no speech at all, or when the business is done with them.',
    schemas.endCallArgs,
    schemas.endCallResult,
    endCall,
    { terminal: true },
  ),
]

const BY_NAME = new Map<string, ToolSpec>(TOOL_SPECS.map((tool) => [tool.name, tool]))

export function findTool(name: string): ToolSpec | null {
  return BY_NAME.get(name) ?? null
}

/** Sanity: the registry and the name list cannot drift apart silently. */
if (BY_NAME.size !== TOOL_NAMES.length) {
  throw new Error(
    `tool registry has ${BY_NAME.size} tools, TOOL_NAMES has ${TOOL_NAMES.length}`,
  )
}

export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchema
}

/**
 * The tool list handed to the model.
 *
 * Order is stable (registry order, not a map iteration) because the tool block is the
 * first thing in a cached prefix: a reordered tool list invalidates the cache on every
 * request and costs real money at scale.
 */
export function toolDefinitions(options: { readonly disabled?: readonly ToolName[] } = {}): readonly ToolDefinition[] {
  const disabled = new Set(options.disabled ?? [])
  return TOOL_SPECS.filter((tool) => !disabled.has(tool.name)).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: toJsonSchema(tool.args),
  }))
}
