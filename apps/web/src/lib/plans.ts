/**
 * The three plans, straight from MASTER-PLAN section 10's unit economics. The pricing
 * page renders this table and so does billing, so a price cannot be right in one place
 * and wrong in the other.
 *
 * Minutes are the billed unit, not calls: a 40-second wrong number and a 9-minute
 * booking are not the same product. Overage is per minute, rounded up per call.
 */

export interface Plan {
  readonly id: 'starter' | 'growth' | 'pro'
  readonly name: string
  readonly priceMinor: number
  readonly includedMinutes: number
  readonly overagePerMinuteMinor: number
  readonly tagline: string
  readonly bestFor: string
  readonly features: readonly string[]
  readonly featured?: boolean
}

export const PLANS: readonly Plan[] = [
  {
    id: 'starter',
    name: 'Starter',
    priceMinor: 249_900,
    includedMinutes: 300,
    overagePerMinuteMinor: 600,
    tagline: 'One location, one number.',
    bestFor: 'A single salon, clinic or workshop taking under ten calls a day.',
    features: [
      '300 talk minutes a month',
      'Bookings, reschedules and cancellations',
      'Lead capture and transfer to a human',
      'Call transcripts and summaries',
      'Email alerts for bookings and leads',
    ],
  },
  {
    id: 'growth',
    name: 'Growth',
    priceMinor: 599_900,
    includedMinutes: 900,
    overagePerMinuteMinor: 600,
    tagline: 'The plan most businesses stay on.',
    bestFor: 'A busy multi-chair salon, a polyclinic, or a studio running classes all day.',
    features: [
      '900 talk minutes a month',
      'Everything in Starter',
      'Unlimited staff and services',
      'Knowledge base the AI answers from',
      'Daily digest and missed-call alerts',
      'Analytics with hour-of-day demand',
    ],
    featured: true,
  },
  {
    id: 'pro',
    name: 'Pro',
    priceMinor: 1_499_900,
    includedMinutes: 2_500,
    overagePerMinuteMinor: 600,
    tagline: 'Multi-branch and agency.',
    bestFor: 'Several locations under one owner, or an agency reselling to its clients.',
    features: [
      '2,500 talk minutes a month',
      'Everything in Growth',
      'Multiple businesses under one login',
      'Agency dashboard and light white-label',
      'Priority transfer routing',
      'Data export and erasure workflows',
    ],
  },
] as const

export const DEFAULT_PLAN_ID = 'starter' as const

export function findPlan(id: string): Plan | undefined {
  return PLANS.find((plan) => plan.id === id)
}

export function planOr(id: string | null | undefined): Plan {
  const found = id === null || id === undefined ? undefined : findPlan(id)
  return found ?? (PLANS[0] as Plan)
}

/** The trial every new business starts on. No card, and it expires into `past_due`. */
export const TRIAL_DAYS = 14
export const TRIAL_MINUTES = 60

/**
 * Overage in paise for minutes past the plan's inclusion. Minutes below the included
 * figure cost nothing extra, and a negative overage is not a refund — it is zero.
 */
export function overageMinor(plan: Plan, minutesUsed: number): number {
  const over = Math.max(0, Math.ceil(minutesUsed) - plan.includedMinutes)
  return over * plan.overagePerMinuteMinor
}
