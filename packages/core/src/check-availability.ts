/**
 * `check_availability` end to end — MASTER-PLAN 5.3 steps 1-5 and 8, wrapped around the
 * pure function in `availability.ts` that does 6 and 7.
 *
 * The split is the point. `computeAvailability` has no repositories and no clock, so it
 * can be tested exhaustively and benchmarked honestly. This file has nothing but
 * loading, holding, and one decision of its own, explained on the function below.
 */

import {
  computeAvailability,
  DEFAULT_SLOT_LIMIT,
  type AvailabilityPreference,
  type NoAvailabilityReason,
  type Slot,
} from './availability'
import { NotFoundError, ServiceUnavailableError } from './errors'
import { createHolds, HOLD_TTL_MS } from './holds'
import type {
  BusinessRepository,
  Clock,
  HoldRepository,
  ScheduleRepository,
  TokenGenerator,
} from './ports'
import { attempt, type Result } from './result'
import { addLocalDays, localDateOf, wallToInstantMs, type LocalDate } from './time/timezone'

export type CheckAvailabilityDeps = {
  readonly businesses: BusinessRepository
  readonly schedule: ScheduleRepository
  readonly holds: HoldRepository
  readonly tokens: TokenGenerator
  readonly clock: Clock
}

export interface CheckAvailabilityInput {
  readonly serviceId: string
  /** A single day, or the start of a range. Defaults to today, business-local. */
  readonly from?: LocalDate
  /** Defaults to `from`. MASTER-PLAN 5.3 caps the span at 14 days. */
  readonly to?: LocalDate
  readonly preference?: AvailabilityPreference
  /** The call these holds belong to. NULL for a dashboard lookup. */
  readonly callId: string | null
  readonly limit?: number
  readonly holdTtlMs?: number
}

export interface OfferedSlot extends Slot {
  /** Opaque. The model never receives a row id it could enumerate or forge. */
  readonly holdToken: string
}

export interface CheckAvailabilityData {
  readonly slots: readonly OfferedSlot[]
  readonly reason: NoAvailabilityReason | null
  readonly timeZone: string
}

/**
 * Loads, computes, holds, and returns at most three times with tokens attached.
 *
 * **The call's existing holds are released before the busy query runs.** MASTER-PLAN 5.4
 * does not say to, and without it the second `check_availability` of a call is strictly
 * worse than the first: the three slots the caller has just rejected are still held by
 * this very call, so they come back as unavailable and the agent offers times further
 * and further out. Releasing first costs nothing — they are this call's own
 * reservations, and by asking again the caller has moved on from them.
 *
 * The ordering matters as much as the release. Deleting *after* the busy query would
 * leave the stale holds in the result set and change nothing.
 */
export async function checkAvailability(
  deps: CheckAvailabilityDeps,
  businessId: string,
  input: CheckAvailabilityInput,
): Promise<Result<CheckAvailabilityData>> {
  return attempt(async () => {
    const now = deps.clock.now()

    // Step 1: business settings — timezone and the three availability policy columns.
    const settings = await deps.businesses.findSettings(businessId)
    if (settings === null) throw new NotFoundError('business', businessId)
    const { timeZone } = settings

    // Step 1: service -> duration, buffers, eligible staff.
    const service = await deps.schedule.findService(businessId, input.serviceId)
    if (service === null) throw new NotFoundError('service', input.serviceId)
    if (!service.isActive) throw new ServiceUnavailableError()

    const staff = await deps.schedule.listEligibleStaff(businessId, input.serviceId)
    if (staff.length === 0) {
      throw new ServiceUnavailableError('Nobody is currently able to perform that service.')
    }
    const staffIds = staff.map((member) => member.id)

    const today = localDateOf(timeZone, now.getTime())
    const from = input.from ?? today
    const to = input.to ?? from

    // Drop this call's own stale reservations before anything reads them back as busy.
    if (input.callId !== null) await deps.holds.deleteForCall(businessId, input.callId)

    // A day either side of the requested range: a booking that starts the evening before
    // and runs past midnight still blocks, and so does a buffer reaching back into the
    // range from the morning after.
    const busyFrom = startOfLocalDay(timeZone, addLocalDays(from, -1))
    const busyTo = startOfLocalDay(timeZone, addLocalDays(to, 2))

    // Steps 2-5. Two of these are cached upstream (hours, schedules); two are the hot
    // queries and must not be.
    const [businessHours, holidays, staffSchedules, timeOff, busy] = await Promise.all([
      deps.schedule.listBusinessHours(businessId),
      deps.schedule.listHolidays(businessId, addLocalDays(from, -1), addLocalDays(to, 1)),
      deps.schedule.listStaffSchedules(businessId, staffIds),
      deps.schedule.listTimeOff(businessId, staffIds, busyFrom, busyTo),
      deps.schedule.listBusy(businessId, staffIds, busyFrom, busyTo, now),
    ])

    // Steps 6-7: the pure part.
    const computed = computeAvailability({
      timeZone,
      now,
      service,
      staff,
      range: { from, to },
      businessHours,
      holidays,
      staffSchedules,
      timeOff,
      busy,
      policy: settings.policy,
      preference: input.preference,
      limit: input.limit ?? DEFAULT_SLOT_LIMIT,
    })

    if (computed.slots.length === 0) {
      return { slots: [], reason: computed.reason, timeZone }
    }

    // Step 8: one hold per offered slot, TTL 120 s.
    const { holds } = await createHolds(deps, businessId, {
      serviceId: service.id,
      callId: input.callId,
      slots: computed.slots.map((slot) => ({
        staffId: slot.staffId,
        startsAt: slot.startsAt,
        endsAt: slot.endsAt,
      })),
      ttlMs: input.holdTtlMs ?? HOLD_TTL_MS,
    })

    // Only offer what was actually reserved. A slot whose hold lost a race in the
    // milliseconds since the scan is one another caller is already being offered, and
    // saying it out loud promises something we cannot deliver.
    const byKey = new Map(
      holds.map((hold) => [`${hold.staffId}|${hold.startsAt.getTime()}`, hold] as const),
    )
    const offered: OfferedSlot[] = []
    for (const slot of computed.slots) {
      const hold = byKey.get(`${slot.staffId}|${slot.startsAt.getTime()}`)
      if (hold !== undefined) offered.push({ ...slot, holdToken: hold.token })
    }

    return {
      slots: offered,
      reason: offered.length === 0 ? 'fully_booked' : null,
      timeZone,
    }
  })
}

function startOfLocalDay(timeZone: string, date: LocalDate): Date {
  return new Date(wallToInstantMs(timeZone, date, 0))
}
