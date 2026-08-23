/**
 * `check_availability`, steps 6 and 7 of MASTER-PLAN 5.3.
 *
 * `computeAvailability` is a pure function. Everything it needs — the service, the
 * hours, the holidays, the schedules, the time off, the appointments, the live holds,
 * and the current instant — arrives in one argument. It performs no I/O, reads no
 * clock, and returns ranked slots. Steps 1-5 of 5.3 (the loads) belong to the caller;
 * step 8 (creating the holds) belongs to `holds.ts`.
 *
 * That split is what makes the 50 ms budget testable. The budget is for the arithmetic,
 * and the arithmetic is the part that can quietly go quadratic. `bench/availability.bench.ts`
 * measures this function on the shape 5.3 names: 14 days, 4 staff, 200 appointments.
 *
 * ---------------------------------------------------------------------------
 * Two places this is deliberately stricter than the prose in 5.3. Both are flagged
 * because a reviewer should agree before they ship.
 *
 * 1. **Buffers apply on both sides of an existing booking.** 5.3 writes the collision
 *    test as "[C - buffer_before, C + duration + buffer_after) does not overlap any
 *    appointment" — the candidate padded, the appointment bare. Taken literally, a
 *    service with a 15-minute `buffer_after` for clean-up would let the next
 *    appointment start the instant the previous one ends, inside the clean-up it just
 *    reserved. So each busy interval is padded with *its own* buffers too, and the test
 *    is overlap between two padded ranges. Back-to-back therefore costs
 *    `buffer_after(previous) + buffer_before(next)`, the same as Square and Acuity.
 *    This is strictly more conservative than 5.3, never less: it can decline to offer a
 *    slot the database would accept, and can never offer one the database would reject.
 *
 * 2. **The three offered slots never overlap each other.** This one is forced. 5.3 says
 *    "return TOP 3" and 5.4 says "create a slot_hold for each" — and for a salon with
 *    one stylist, a 60-minute service, and 15-minute granularity, the three
 *    highest-ranked slots are 09:00, 09:15 and 09:30, which overlap. Holding all three
 *    is impossible: `slot_holds_no_overlap` rejects the second and the third, so the
 *    agent would speak three times and be able to honour only one of them.
 *
 *    It is also the right answer for a phone call independently of the constraint. "Nine
 *    o'clock, nine fifteen, or nine thirty" is not a choice; "nine, ten, or eleven" is,
 *    and it is what a receptionist says. So the top-N selection is greedy over the ranked
 *    list, skipping anything that overlaps a slot already chosen. The cost is visible and
 *    accepted: on a nearly-full day where the only free times *do* overlap, the caller
 *    hears one time rather than three. `allSlots` still carries every free time for the
 *    dashboard.
 * ---------------------------------------------------------------------------
 */

import { InvalidInputError } from './errors'
import {
  firstEndingAfter,
  intersectAll,
  mergeOverlapping,
  sortByStart,
  subtractAll,
  type Interval,
} from './time/interval'
import {
  MS_PER_DAY,
  MS_PER_MINUTE,
  addLocalDays,
  eachLocalDate,
  instantToWall,
  localDaysBetween,
  parseLocalTime,
  wallToInstantMs,
  weekdayOf,
  type LocalDate,
  type LocalTime,
  type Weekday,
} from './time/timezone'
import {
  DEFAULT_AVAILABILITY_POLICY,
  partOfDayFor,
  type AvailabilityPolicy,
  type BusinessHoursRow,
  type BusyRow,
  type HolidayRow,
  type PartOfDay,
  type ServiceRow,
  type StaffRow,
  type StaffScheduleRow,
  type StaffTimeOffRow,
} from './types'

/** MASTER-PLAN 5.3: "date range (max 14 days)". */
export const MAX_RANGE_DAYS = 14

/** MASTER-PLAN 5.3 step 8: "Return TOP 3 ONLY." */
export const DEFAULT_SLOT_LIMIT = 3

/* ------------------------------------------------------------------- input */

export interface AvailabilityRange {
  readonly from: LocalDate
  readonly to: LocalDate
}

export interface AvailabilityPreference {
  /** A hard filter, not a preference: "with Priya" means only Priya. */
  readonly staffId?: string | undefined
  /** Soft. Matching slots rank first; non-matching still fill the tail. */
  readonly partOfDay?: PartOfDay | undefined
  /**
   * Soft, `'HH:mm'` local. "Around four-ish" ranks 16:00 above 09:00 without hiding
   * 09:00 when 16:00 is gone.
   */
  readonly nearTime?: LocalTime | undefined
}

export interface AvailabilityInput {
  /** IANA zone from `businesses.timezone`. All wall-clock arithmetic happens in it. */
  readonly timeZone: string
  /** The instant the request is being answered at. Injected, never read from a clock. */
  readonly now: Date
  readonly service: ServiceRow
  /** Staff who can perform the service, already filtered by `service_staff`. */
  readonly staff: readonly StaffRow[]
  readonly range: AvailabilityRange
  readonly businessHours: readonly BusinessHoursRow[]
  readonly holidays: readonly HolidayRow[]
  readonly staffSchedules: readonly StaffScheduleRow[]
  readonly timeOff: readonly StaffTimeOffRow[]
  /** Active appointments and live holds, already filtered to eligible staff. */
  readonly busy: readonly BusyRow[]
  readonly policy?: AvailabilityPolicy | undefined
  readonly preference?: AvailabilityPreference | undefined
  /** Defaults to 3. Raise it for the dashboard, never for a phone call. */
  readonly limit?: number | undefined
}

/* ------------------------------------------------------------------ output */

export interface Slot {
  readonly staffId: string
  readonly staffName: string
  readonly startsAt: Date
  readonly endsAt: Date
  /** The local date the slot falls on. Not derivable from `startsAt` without the zone. */
  readonly localDate: LocalDate
  readonly localTime: LocalTime
  readonly partOfDay: PartOfDay
}

/**
 * Why the answer is empty. The agent says something different for each — "we're closed
 * Sunday" is a useful reply and "no availability" is not — and none of it requires the
 * model to guess, which 5.1 forbids.
 */
export type NoAvailabilityReason =
  | 'closed_every_day'
  | 'no_eligible_staff'
  | 'staff_not_scheduled'
  | 'service_does_not_fit'
  | 'outside_notice_window'
  | 'fully_booked'

export interface AvailabilityResult {
  readonly slots: readonly Slot[]
  /**
   * Every free slot found, in rank order, before the top-N cut. The dashboard shows
   * these; a phone call never does. Deduplicated by start instant like `slots`.
   */
  readonly allSlots: readonly Slot[]
  /** Non-null exactly when `slots` is empty. */
  readonly reason: NoAvailabilityReason | null
  /** Candidates the loop examined. Diagnostics and the benchmark, nothing else. */
  readonly candidatesConsidered: number
}

/* ------------------------------------------------------------ internal shapes */

interface StaffScan {
  readonly staff: StaffRow
  /** Weekday -> working periods, in minutes past local midnight, merged. */
  readonly scheduleByWeekday: ReadonlyMap<Weekday, readonly Interval[]>
  readonly timeOff: readonly Interval[]
  /** Disjoint, sorted, already padded with each booking's own buffers. */
  readonly busy: readonly Interval[]
  /** Active bookings in the range. Feeds the load-balance tiebreak in step 7. */
  readonly load: number
}

interface RankedSlot {
  readonly slot: Slot
  readonly load: number
  readonly minutesFromMidnight: number
}

/** Everything the scan learned about *why* it found nothing. */
interface EmptinessTrace {
  anyStaffScheduled: boolean
  anyCandidateGenerated: boolean
  anyCandidateInTimeWindow: boolean
}

/* ---------------------------------------------------------------- the function */

export function computeAvailability(input: AvailabilityInput): AvailabilityResult {
  const policy = resolvePolicy(input.policy)
  const limit = resolveLimit(input.limit)
  const { timeZone, service } = input

  assertServiceIsBookable(service)

  const nowMs = input.now.getTime()
  const earliestMs = nowMs + policy.minNoticeMinutes * MS_PER_MINUTE
  const latestMs = nowMs + policy.maxAdvanceDays * MS_PER_DAY

  const dates = resolveDates(input.range, timeZone, nowMs, policy)
  const eligible = input.staff.filter((member) => member.isActive)
  const requestedStaff = input.preference?.staffId
  const members =
    requestedStaff === undefined ? eligible : eligible.filter((s) => s.id === requestedStaff)

  if (members.length === 0) return empty('no_eligible_staff')
  // The whole requested range is behind `now`, or past `max_advance_days`.
  if (dates.length === 0) return empty('outside_notice_window')

  const hoursByWeekday = indexBusinessHours(input.businessHours)
  const holidaysByDate = indexHolidays(input.holidays)

  // Business hours resolve per *date*, not per staff, so resolve them once for the
  // whole range instead of once per staff per date.
  const openWindows = new Map<LocalDate, readonly Interval[]>()
  let anyDayOpen = false

  for (const date of dates) {
    const windows = businessWindowsFor(date, hoursByWeekday, holidaysByDate)
    if (windows.length > 0) anyDayOpen = true
    openWindows.set(date, windows)
  }
  if (!anyDayOpen) return empty('closed_every_day')

  const scans = buildStaffScans(input, members)

  const bufferBeforeMs = service.bufferBeforeMin * MS_PER_MINUTE
  const bufferAfterMs = service.bufferAfterMin * MS_PER_MINUTE
  const durationMs = service.durationMin * MS_PER_MINUTE
  const step = policy.slotGranularityMin * MS_PER_MINUTE

  const trace: EmptinessTrace = {
    anyStaffScheduled: false,
    anyCandidateGenerated: false,
    anyCandidateInTimeWindow: false,
  }
  const found: RankedSlot[] = []
  let candidatesConsidered = 0

  // Staff outer, day inner: candidates then advance monotonically for one staff member,
  // so the busy-list cursor only ever moves forward. Reversing the loops would force a
  // rescan of the busy list at every day boundary.
  for (const scan of scans) {
    let busyCursor = 0

    for (const date of dates) {
      const business = openWindows.get(date)
      if (business === undefined || business.length === 0) continue

      const staffWindows = scan.scheduleByWeekday.get(weekdayOf(date))
      if (staffWindows === undefined || staffWindows.length === 0) continue
      trace.anyStaffScheduled = true

      // Business hours ∩ staff schedule, in local minutes. Both are wall clock, so
      // intersecting before converting keeps it to one conversion per resulting piece
      // and sidesteps the question of what a DST jump does to an intersection.
      const localWindows = intersectAll(business, staffWindows)
      if (localWindows.length === 0) continue

      const instantWindows = localWindows.map((window) => ({
        start: wallToInstantMs(timeZone, date, window.start),
        end: wallToInstantMs(timeZone, date, window.end),
      }))

      // Time off is stored as instants, so it can only be subtracted after conversion.
      const working = subtractAll(instantWindows, scan.timeOff)

      for (const window of working) {
        // "keep candidate C if C + duration <= window.end" — so the last legal start is
        // exactly `window.end - duration`, and a start one minute later is out.
        const lastStart = window.end - durationMs
        if (lastStart < window.start) continue

        for (let start = window.start; start <= lastStart; start += step) {
          candidatesConsidered += 1
          trace.anyCandidateGenerated = true

          if (start < earliestMs) continue
          if (start > latestMs) break
          trace.anyCandidateInTimeWindow = true

          const paddedStart = start - bufferBeforeMs
          const paddedEnd = start + durationMs + bufferAfterMs

          busyCursor = advanceCursor(scan.busy, busyCursor, paddedStart)
          if (isBlocked(scan.busy, busyCursor, paddedStart, paddedEnd)) continue

          const wall = instantToWall(timeZone, start)
          found.push({
            slot: {
              staffId: scan.staff.id,
              staffName: scan.staff.name,
              startsAt: new Date(start),
              endsAt: new Date(start + durationMs),
              localDate: wall.date,
              localTime: wall.time,
              partOfDay: partOfDayFor(wall.minutesFromMidnight),
            },
            load: scan.load,
            minutesFromMidnight: wall.minutesFromMidnight,
          })
        }
      }
    }
  }

  const allSlots = dedupeByInstant(rank(found, input.preference))

  if (allSlots.length === 0) {
    return { slots: [], allSlots: [], reason: reasonFor(trace), candidatesConsidered }
  }
  return {
    slots: pickNonOverlapping(allSlots, limit),
    allSlots,
    reason: null,
    candidatesConsidered,
  }
}

function empty(reason: NoAvailabilityReason): AvailabilityResult {
  return { slots: [], allSlots: [], reason, candidatesConsidered: 0 }
}

function reasonFor(trace: EmptinessTrace): NoAvailabilityReason {
  if (!trace.anyStaffScheduled) return 'staff_not_scheduled'
  // Windows existed but nothing of this length fits in one: a 90-minute service against
  // a 60-minute lunch-break shift. Saying "fully booked" there would be a lie.
  if (!trace.anyCandidateGenerated) return 'service_does_not_fit'
  if (!trace.anyCandidateInTimeWindow) return 'outside_notice_window'
  return 'fully_booked'
}

/* ------------------------------------------------------------------- policy */

function resolvePolicy(policy: AvailabilityPolicy | undefined): AvailabilityPolicy {
  const resolved = policy ?? DEFAULT_AVAILABILITY_POLICY

  if (!Number.isInteger(resolved.slotGranularityMin) || resolved.slotGranularityMin <= 0) {
    throw new InvalidInputError('slotGranularityMin', 'must be a positive whole number')
  }
  if (resolved.minNoticeMinutes < 0) {
    throw new InvalidInputError('minNoticeMinutes', 'must not be negative')
  }
  if (resolved.maxAdvanceDays < 1) {
    throw new InvalidInputError('maxAdvanceDays', 'must be at least 1')
  }
  return resolved
}

function resolveLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_SLOT_LIMIT
  if (!Number.isInteger(limit) || limit < 1) {
    throw new InvalidInputError('limit', 'must be a whole number of at least 1')
  }
  return limit
}

function assertServiceIsBookable(service: ServiceRow): void {
  if (!service.isActive) {
    throw new InvalidInputError('service', 'is not active and must not reach availability')
  }
  if (!Number.isInteger(service.durationMin) || service.durationMin <= 0) {
    throw new InvalidInputError('service.durationMin', 'must be a positive whole number')
  }
  if (service.bufferBeforeMin < 0 || service.bufferAfterMin < 0) {
    throw new InvalidInputError('service buffers', 'must not be negative')
  }
}

/**
 * The local dates worth scanning: the requested range, then clipped to today at the
 * near end and to `max_advance_days` at the far end.
 *
 * The 14-day cap is validated against what was *asked for*, before clipping, so the
 * limit means the same thing to every tenant regardless of their booking horizon.
 * Clipping afterwards is what keeps the benchmark honest: a business with a 7-day
 * horizon asked about "the next fortnight" scans 7 days, not 14 with half discarded.
 */
function resolveDates(
  range: AvailabilityRange,
  timeZone: string,
  nowMs: number,
  policy: AvailabilityPolicy,
): LocalDate[] {
  const requestedSpan = localDaysBetween(range.from, range.to)
  if (requestedSpan < 0) {
    throw new InvalidInputError('range', `${range.from} is after ${range.to}`)
  }
  if (requestedSpan >= MAX_RANGE_DAYS) {
    throw new InvalidInputError(
      'range',
      `must span at most ${MAX_RANGE_DAYS} days, received ${requestedSpan + 1}`,
    )
  }

  const today = instantToWall(timeZone, nowMs).date
  const horizon = addLocalDays(today, policy.maxAdvanceDays)

  // `'yyyy-MM-dd'` sorts lexicographically exactly as it sorts chronologically, which is
  // the entire reason the format is fixed-width and zero-padded.
  const from = range.from < today ? today : range.from
  const to = range.to > horizon ? horizon : range.to

  return localDaysBetween(from, to) < 0 ? [] : eachLocalDate(from, to)
}

/* --------------------------------------------------------------- indexing */

function indexBusinessHours(rows: readonly BusinessHoursRow[]): ReadonlyMap<Weekday, Interval[]> {
  const byWeekday = new Map<Weekday, Interval[]>()

  for (const row of rows) {
    if (row.isClosed) continue
    const window = { start: parseLocalTime(row.opensAt), end: parseLocalTime(row.closesAt) }
    if (window.end <= window.start) {
      // The schema's CHECK forbids this. Overnight hours are two rows on two weekdays
      // (MASTER-PLAN 4.1), never one wrapping row, so a wrap here is corrupt data
      // rather than a case to handle.
      throw new InvalidInputError(
        'businessHours',
        `${row.opensAt}-${row.closesAt} does not advance`,
      )
    }
    const existing = byWeekday.get(row.weekday)
    if (existing === undefined) byWeekday.set(row.weekday, [window])
    else existing.push(window)
  }

  for (const [weekday, windows] of byWeekday) byWeekday.set(weekday, mergeOverlapping(windows))
  return byWeekday
}

function indexHolidays(rows: readonly HolidayRow[]): ReadonlyMap<LocalDate, HolidayRow> {
  const byDate = new Map<LocalDate, HolidayRow>()
  for (const row of rows) byDate.set(row.date, row)
  return byDate
}

/**
 * The opening periods for one date, in minutes past local midnight.
 *
 * A holiday row wins outright. `is_closed` closes the day; otherwise the row's own
 * hours *replace* the weekday's — a half-day is the day's hours, not a further
 * constraint on them. A holiday row with `is_closed: false` and no hours is meaningless
 * data, and is treated as closed rather than falling back to a full day, because
 * "we opened on Diwali by accident" is the worse of the two failures.
 */
function businessWindowsFor(
  date: LocalDate,
  hoursByWeekday: ReadonlyMap<Weekday, Interval[]>,
  holidaysByDate: ReadonlyMap<LocalDate, HolidayRow>,
): readonly Interval[] {
  const holiday = holidaysByDate.get(date)

  if (holiday !== undefined) {
    if (holiday.isClosed) return []
    if (holiday.opensAt === null || holiday.closesAt === null) return []

    const window = { start: parseLocalTime(holiday.opensAt), end: parseLocalTime(holiday.closesAt) }
    return window.end > window.start ? [window] : []
  }

  return hoursByWeekday.get(weekdayOf(date)) ?? []
}

function buildStaffScans(input: AvailabilityInput, members: readonly StaffRow[]): StaffScan[] {
  const wanted = new Set(members.map((member) => member.id))

  const schedulesByStaff = new Map<string, Map<Weekday, Interval[]>>()
  for (const row of input.staffSchedules) {
    if (!wanted.has(row.staffId)) continue

    const window = { start: parseLocalTime(row.startsAt), end: parseLocalTime(row.endsAt) }
    if (window.end <= window.start) {
      throw new InvalidInputError(
        'staffSchedules',
        `${row.startsAt}-${row.endsAt} does not advance`,
      )
    }
    let byWeekday = schedulesByStaff.get(row.staffId)
    if (byWeekday === undefined) {
      byWeekday = new Map()
      schedulesByStaff.set(row.staffId, byWeekday)
    }
    const windows = byWeekday.get(row.weekday)
    if (windows === undefined) byWeekday.set(row.weekday, [window])
    else windows.push(window)
  }

  const timeOffByStaff = new Map<string, Interval[]>()
  for (const row of input.timeOff) {
    if (!wanted.has(row.staffId)) continue
    const entry = { start: row.startsAt.getTime(), end: row.endsAt.getTime() }
    if (entry.end <= entry.start) continue
    const existing = timeOffByStaff.get(row.staffId)
    if (existing === undefined) timeOffByStaff.set(row.staffId, [entry])
    else existing.push(entry)
  }

  const busyByStaff = new Map<string, Interval[]>()
  const loadByStaff = new Map<string, number>()
  for (const row of input.busy) {
    if (!wanted.has(row.staffId)) continue

    // Pad each existing booking with its own buffers. See deviation note 1 at the top:
    // this is what stops a new appointment's setup landing inside the previous
    // appointment's clean-up.
    const entry = {
      start: row.startsAt.getTime() - row.bufferBeforeMin * MS_PER_MINUTE,
      end: row.endsAt.getTime() + row.bufferAfterMin * MS_PER_MINUTE,
    }
    if (entry.end <= entry.start) continue

    const existing = busyByStaff.get(row.staffId)
    if (existing === undefined) busyByStaff.set(row.staffId, [entry])
    else existing.push(entry)

    // Holds are transient and belong to a caller who may still hang up. Counting them
    // as load would let one indecisive caller push everyone else onto another stylist.
    if (row.kind === 'appointment') {
      loadByStaff.set(row.staffId, (loadByStaff.get(row.staffId) ?? 0) + 1)
    }
  }

  return members.map((member) => {
    const scheduleByWeekday = new Map<Weekday, readonly Interval[]>()
    const schedule = schedulesByStaff.get(member.id)
    if (schedule !== undefined) {
      for (const [weekday, windows] of schedule) {
        scheduleByWeekday.set(weekday, mergeOverlapping(windows))
      }
    }

    return {
      staff: member,
      scheduleByWeekday,
      timeOff: sortByStart(timeOffByStaff.get(member.id) ?? []),
      // Merged so the busy list is disjoint with monotonic ends — the precondition the
      // forward cursor and `firstEndingAfter` both rely on.
      busy: mergeOverlapping(busyByStaff.get(member.id) ?? []),
      load: loadByStaff.get(member.id) ?? 0,
    }
  })
}

/* ------------------------------------------------------------- busy cursor */

/**
 * Moves the cursor past every busy interval ending at or before `paddedStart`.
 *
 * Sound only because candidates are generated in increasing order per staff member and
 * the busy list is disjoint and sorted: an interval that cannot block this candidate can
 * never block a later one either.
 */
function advanceCursor(busy: readonly Interval[], cursor: number, paddedStart: number): number {
  if (cursor >= busy.length) return cursor
  if ((busy[cursor] as Interval).end > paddedStart) return cursor

  // A binary search rather than a walk: a caller asking about next Friday should not
  // step past a fortnight of bookings one at a time.
  return firstEndingAfter(busy, paddedStart)
}

function isBlocked(
  busy: readonly Interval[],
  cursor: number,
  paddedStart: number,
  paddedEnd: number,
): boolean {
  for (let index = cursor; index < busy.length; index += 1) {
    const entry = busy[index] as Interval
    if (entry.start >= paddedEnd) return false
    if (entry.end > paddedStart) return true
  }
  return false
}

/* ---------------------------------------------------------------- ranking */

/**
 * MASTER-PLAN 5.3 step 7: "caller's stated preference > earliest > staff load balance".
 *
 * Read as a lexicographic comparator, not as three filters. Preference decides first;
 * among equally-preferred slots the earliest wins; and load balance only ever breaks a
 * tie between two staff free at the very same instant. That ordering is what makes "the
 * first time I offer is the soonest one that matches what you asked for" true, which is
 * the sentence the caller actually hears.
 *
 * Preference ranks rather than filters, so a caller who asks for the afternoon and finds
 * it full still hears the morning times instead of "nothing available".
 */
function rank(
  slots: readonly RankedSlot[],
  preference: AvailabilityPreference | undefined,
): Slot[] {
  const wantedPart = preference?.partOfDay
  const nearMinutes =
    preference?.nearTime === undefined ? null : parseLocalTime(preference.nearTime)

  const scored = slots.map((entry) => ({
    entry,
    // 0 sorts first. With no preference every slot scores 0 and the comparator falls
    // straight through to "earliest".
    partScore: wantedPart === undefined || entry.slot.partOfDay === wantedPart ? 0 : 1,
    nearScore: nearMinutes === null ? 0 : Math.abs(entry.minutesFromMidnight - nearMinutes),
  }))

  scored.sort((a, b) => {
    if (a.partScore !== b.partScore) return a.partScore - b.partScore
    if (a.nearScore !== b.nearScore) return a.nearScore - b.nearScore

    const byTime = a.entry.slot.startsAt.getTime() - b.entry.slot.startsAt.getTime()
    if (byTime !== 0) return byTime

    if (a.entry.load !== b.entry.load) return a.entry.load - b.entry.load
    // Deterministic last resort. Without it, two staff with identical load come back in
    // whatever order the input happened to arrive and the eval harness goes flaky.
    return a.entry.slot.staffId < b.entry.slot.staffId ? -1 : 1
  })

  return scored.map((entry) => entry.entry.slot)
}

/**
 * Keeps the best-ranked slot per start instant.
 *
 * With four staff free at 15:30 the four best rows are four copies of 15:30, and the
 * agent would read the caller "three thirty, three thirty, or three thirty". The
 * best-ranked staff member for each instant wins and the rest are dropped.
 */
function dedupeByInstant(ranked: readonly Slot[]): Slot[] {
  const seen = new Set<number>()
  const unique: Slot[] = []

  for (const slot of ranked) {
    const key = slot.startsAt.getTime()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(slot)
  }
  return unique
}

/**
 * The top `limit` slots that do not overlap one another. See deviation note 2 at the
 * top of this file for why they must not.
 *
 * Greedy over the ranked list, which is optimal for what is being asked: the first
 * choice must be the best-ranked slot available, and every later choice must be the
 * best-ranked slot compatible with the ones already spoken. Interval scheduling has a
 * cleverer answer when the goal is to *maximise the count*, but the goal here is three
 * good times in rank order, and a caller would rather hear the soonest slot than hear
 * four they like less.
 *
 * `limit` is 3 in practice, so the quadratic scan is over at most three comparisons.
 */
function pickNonOverlapping(ranked: readonly Slot[], limit: number): Slot[] {
  const chosen: Slot[] = []

  for (const slot of ranked) {
    if (chosen.length >= limit) break

    const clashes = chosen.some(
      (taken) =>
        slot.startsAt.getTime() < taken.endsAt.getTime() &&
        taken.startsAt.getTime() < slot.endsAt.getTime(),
    )
    if (!clashes) chosen.push(slot)
  }
  return chosen
}
