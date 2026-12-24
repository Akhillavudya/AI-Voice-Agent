/**
 * Every tool in MASTER-PLAN 5.2 / AGENT.md §2, arguments and results.
 *
 * Arguments are what the model may send; results are what it may see. Both are
 * validated — inbound so a malformed call becomes a structured error the model can fix
 * (rule 3), outbound so a core function that returns `undefined` for a field is caught
 * here rather than narrated confidently to a caller (rule 8).
 *
 * Every args schema is `.strict()`. That is the second layer of the injection defence
 * in AGENT.md §3.2: the most a successful injection can do is call an existing tool with
 * different arguments, and an unknown key — `business_id` above all — is a validation
 * error before any handler runs.
 */

import { z } from 'zod'
import {
  e164,
  holdToken,
  isoDate,
  isoDateTime,
  money,
  opaqueId,
  partOfDay,
  toolResult,
} from './primitives'

/* ------------------------------------------------------ 2.1 get_business_info */

export const getBusinessInfoArgs = z.object({}).strict()

export const getBusinessInfoResult = toolResult(
  z.object({
    name: z.string(),
    industry: z.string(),
    description: z.string().nullable(),
    address: z.string().nullable(),
    public_phone: e164.nullable(),
    website: z.string().nullable(),
    timezone: z.string(),
    local_time: isoDateTime,
    is_open_now: z.boolean(),
    closes_at_today: isoDateTime.nullable(),
    reopens_at: isoDateTime.nullable().describe('set when is_open_now is false'),
  }),
)

/* --------------------------------------------------------------- 2.2 get_hours */

export const getHoursArgs = z
  .object({
    from: isoDate.optional().describe('defaults to today'),
    to: isoDate.optional().describe('defaults to from + 7 days, max 30 days'),
  })
  .strict()

export const weekdayName = z.enum([
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
])

export const getHoursResult = toolResult(
  z.object({
    timezone: z.string(),
    days: z
      .array(
        z.object({
          date: isoDate,
          weekday: weekdayName,
          is_closed: z.boolean(),
          closed_reason: z.string().nullable().describe('holiday name, or null'),
          // A salon with a lunch break is two windows, not an edge case.
          windows: z.array(
            z.object({
              opens_at: isoDateTime,
              closes_at: isoDateTime,
              spoken: z.string().describe('e.g. "9 AM to 1 PM"'),
            }),
          ),
        }),
      )
      .max(30),
  }),
)

/* ----------------------------------------------------------- 2.3 list_services */

export const listServicesArgs = z
  .object({
    query: z.string().min(1).max(80).optional().describe('free text, e.g. "hair colour"'),
    limit: z.number().int().min(1).max(20).default(10),
  })
  .strict()

const serviceSummary = z.object({
  service_id: opaqueId,
  name: z.string(),
  description: z.string().nullable(),
  price: money,
  duration_min: z.number().int().positive(),
  spoken_duration: z.string().describe('e.g. "about 45 minutes"'),
})

export const listServicesResult = toolResult(
  z.object({
    services: z.array(serviceSummary).max(20),
    total_count: z.number().int().nonnegative().describe('how many matched before limit'),
    truncated: z.boolean(),
  }),
)

/* ------------------------------------------------------------- 2.4 get_service */

export const getServiceArgs = z.object({ service_id: opaqueId }).strict()

export const getServiceResult = toolResult(
  serviceSummary.extend({
    available_staff: z.array(z.object({ staff_id: opaqueId, name: z.string() })).max(20),
  }),
)

/* -------------------------------------------------------- 2.5 search_knowledge */

export const searchKnowledgeArgs = z.object({ question: z.string().min(3).max(300) }).strict()

export const searchKnowledgeResult = toolResult(
  z.object({
    matches: z
      .array(
        z.object({
          question: z.string().nullable(),
          answer: z.string(),
          kind: z.enum(['faq', 'policy', 'note']),
          score: z.number().min(0).max(1),
        }),
      )
      .max(3),
    /**
     * True when nothing cleared the relevance floor. A separate flag rather than an
     * empty array because an empty array is easy for a model to gloss over, and the
     * "FAQ miss (must not invent)" scenario is exactly that gloss.
     */
    no_confident_match: z.boolean(),
  }),
)

/* ------------------------------------------------------------ 2.6 find_customer */

export const findCustomerArgs = z.object({ phone: e164 }).strict()

export const findCustomerResult = toolResult(
  z.object({
    found: z.boolean(),
    customer_id: opaqueId.nullable(),
    name: z.string().nullable(),
    visit_count: z.number().int().nonnegative(),
    last_visit_at: isoDateTime.nullable(),
    last_service_name: z.string().nullable(),
    // One upcoming appointment and coarse history. A caller who has spoofed a number
    // should learn as little as possible.
    upcoming_appointment: z
      .object({
        appointment_id: opaqueId,
        // The service is carried so a reschedule can search the same service without
        // making the caller name it again. It is the id they were already given.
        service_id: opaqueId,
        starts_at: isoDateTime,
        spoken_time: z.string(),
        service_name: z.string(),
        staff_name: z.string(),
      })
      .nullable(),
  }),
)

/* ------------------------------------------- 2.7 list_customer_appointments */

export const listCustomerAppointmentsArgs = z
  .object({
    customer_id: opaqueId,
    scope: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
    limit: z.number().int().min(1).max(10).default(5),
  })
  .strict()

export const listCustomerAppointmentsResult = toolResult(
  z.object({
    appointments: z
      .array(
        z.object({
          appointment_id: opaqueId,
          service_id: opaqueId,
          starts_at: isoDateTime,
          spoken_time: z.string().describe('e.g. "Tuesday the 24th at 3:30 in the afternoon"'),
          service_name: z.string(),
          staff_name: z.string(),
          status: z.enum(['scheduled', 'confirmed', 'completed', 'cancelled', 'no_show']),
        }),
      )
      .max(10),
  }),
)

/* ------------------------------------------------------- 2.8 check_availability */

export const checkAvailabilityArgs = z
  .object({
    service_id: opaqueId,
    date: isoDate.optional(),
    date_from: isoDate.optional(),
    date_to: isoDate.optional().describe('range is capped at 14 days'),
    staff_id: opaqueId.optional().describe('only when the caller asked for someone by name'),
    part_of_day: partOfDay.default('any'),
    preferred_time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional()
      .describe('the caller said "around 4". Ranking only, never a hard filter.'),
  })
  .strict()
  .refine((args) => args.date !== undefined || args.date_from !== undefined, {
    message: 'provide either date, or date_from (with optional date_to)',
  })

export const checkAvailabilityResult = toolResult(
  z.object({
    /** At most three. A voice caller cannot process nine times (MASTER-PLAN 5.3 step 8). */
    slots: z
      .array(
        z.object({
          hold_token: holdToken,
          starts_at: isoDateTime,
          ends_at: isoDateTime,
          spoken_time: z.string().describe('e.g. "half past three on Tuesday"'),
          staff_id: opaqueId,
          staff_name: z.string(),
        }),
      )
      .max(3),
    hold_expires_at: isoDateTime.nullable().describe('all returned holds expire at this instant'),
    searched_from: isoDate,
    searched_to: isoDate,
    no_availability_reason: z
      .enum(['fully_booked', 'closed_all_days', 'staff_unavailable', 'too_soon', 'too_far'])
      .nullable(),
    next_available_date: isoDate
      .nullable()
      .describe('the first date outside the searched range with capacity'),
  }),
)

/* --------------------------------------------------------- 2.9 book_appointment */

export const bookAppointmentArgs = z
  .object({
    hold_token: holdToken,
    customer_name: z.string().min(1).max(120),
    customer_phone: e164,
    notes: z.string().max(500).optional(),
    /**
     * MUST be true. The prompt requires reading the details back and getting a yes
     * first; the executor rejects the call outright when this is absent (rule 4). It
     * does not helpfully proceed.
     */
    confirmed_by_caller: z.literal(true),
  })
  .strict()

export const bookAppointmentResult = toolResult(
  z.object({
    appointment_id: opaqueId,
    starts_at: isoDateTime,
    ends_at: isoDateTime,
    spoken_time: z.string(),
    service_name: z.string(),
    staff_name: z.string(),
    price: money,
    customer_id: opaqueId,
    customer_was_existing: z.boolean(),
  }),
)

/* --------------------------------------------------- 2.10 reschedule_appointment */

export const rescheduleAppointmentArgs = z
  .object({
    appointment_id: opaqueId,
    hold_token: holdToken.describe('from a fresh check_availability'),
    confirmed_by_caller: z.literal(true),
  })
  .strict()

export const rescheduleAppointmentResult = toolResult(
  z.object({
    appointment_id: opaqueId,
    previous_starts_at: isoDateTime,
    starts_at: isoDateTime,
    ends_at: isoDateTime,
    spoken_time: z.string(),
    service_name: z.string(),
    staff_name: z.string(),
  }),
)

/* ------------------------------------------------------ 2.11 cancel_appointment */

export const cancelAppointmentArgs = z
  .object({
    appointment_id: opaqueId,
    reason: z.string().max(300).optional(),
    confirmed_by_caller: z.literal(true),
  })
  .strict()

export const cancelAppointmentResult = toolResult(
  z.object({
    appointment_id: opaqueId,
    cancelled_starts_at: isoDateTime,
    spoken_time: z.string(),
    service_name: z.string(),
    /** From knowledge_entries policy, never from the model's own idea of fairness. */
    cancellation_policy_note: z.string().nullable(),
  }),
)

/* ---------------------------------------------------------- 2.12 upsert_customer */

export const upsertCustomerArgs = z
  .object({
    phone: e164,
    name: z.string().min(1).max(120).optional(),
    email: z.string().email().max(200).optional(),
  })
  .strict()

export const upsertCustomerResult = toolResult(
  z.object({ customer_id: opaqueId, created: z.boolean() }),
)

/* ---------------------------------------------------------------- 2.13 create_lead */

export const createLeadArgs = z
  .object({
    name: z.string().min(1).max(120),
    phone: e164,
    interest: z.string().min(3).max(300).describe('what they wanted, in their words'),
    preferred_time: z.string().max(120).optional().describe('free text, e.g. "weekday evenings"'),
    notes: z.string().max(500).optional(),
  })
  .strict()

export const createLeadResult = toolResult(
  z.object({ lead_id: opaqueId, created: z.boolean() }),
)

/* --------------------------------------------------------------- 2.14 add_call_note */

export const addCallNoteArgs = z.object({ text: z.string().min(1).max(1000) }).strict()

export const addCallNoteResult = toolResult(z.object({ saved: z.literal(true) }))

/* ----------------------------------------------------------- 2.15 transfer_to_human */

export const transferToHumanArgs = z
  .object({
    reason: z.enum([
      'caller_requested',
      'complaint',
      'out_of_scope',
      'repeated_tool_failure',
      'sensitive_topic',
      'unresolved_after_three_turns',
    ]),
    context_summary: z
      .string()
      .max(400)
      .describe('one or two sentences for the human picking up'),
  })
  .strict()

export const transferToHumanResult = toolResult(
  z.object({
    /** false = nobody available. The agent must then offer voicemail, never promise a
     *  transfer that is not happening. */
    transferring: z.boolean(),
    to_description: z
      .string()
      .nullable()
      .describe('e.g. "the front desk" — never the raw number'),
    fallback: z.enum(['voicemail', 'lead', 'none']).nullable(),
  }),
)

/* -------------------------------------------------------------- 2.16 take_voicemail */

export const takeVoicemailArgs = z
  .object({
    reason: z.enum(['after_hours', 'transfer_unavailable', 'caller_requested', 'system_failure']),
  })
  .strict()

export const takeVoicemailResult = toolResult(
  z.object({ recording: z.boolean(), prompt_to_speak: z.string() }),
)

/* --------------------------------------------------------------------- 2.17 end_call */

export const endCallArgs = z
  .object({
    reason: z.enum(['completed', 'caller_said_goodbye', 'wrong_number', 'no_speech', 'abusive']),
    closing_line: z.string().max(200).optional(),
  })
  .strict()

export const endCallResult = toolResult(z.object({ ending: z.literal(true) }))

/* ------------------------------------------------------------------ the names */

export const TOOL_NAMES = [
  'get_business_info',
  'get_hours',
  'list_services',
  'get_service',
  'search_knowledge',
  'find_customer',
  'list_customer_appointments',
  'check_availability',
  'book_appointment',
  'reschedule_appointment',
  'cancel_appointment',
  'upsert_customer',
  'create_lead',
  'add_call_note',
  'transfer_to_human',
  'take_voicemail',
  'end_call',
] as const

export type ToolName = (typeof TOOL_NAMES)[number]

/**
 * The three tools that change the world and therefore need a spoken yes first
 * (AGENT.md §4 rule 4).
 */
export const CONFIRMING_TOOLS: readonly ToolName[] = [
  'book_appointment',
  'reschedule_appointment',
  'cancel_appointment',
]
