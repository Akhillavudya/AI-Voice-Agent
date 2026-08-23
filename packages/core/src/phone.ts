/**
 * E.164 validation.
 *
 * **Normalisation is not here, and that is deliberate.** MASTER-PLAN 4.2 says to
 * normalise on write with `libphonenumber-js`, defaulting the region from
 * `businesses.locale`. That is a boundary job: it belongs where raw input arrives —
 * a speech transcript in `packages/agent`, a form post in `apps/web` — because only the
 * boundary knows the region and only the boundary can ask the caller again when the
 * number is unparseable. `packages/core` takes numbers that are already E.164 and
 * refuses anything else, which keeps the metadata tables of the world out of a package
 * whose whole purpose is to have no dependencies.
 *
 * The consequence to be aware of: a caller saying "nine eight seven six five..." is
 * turned into `+919876...` before it reaches any function in this package.
 */

import { InvalidInputError } from './errors'
import type { E164 } from './types'

/**
 * `+` then a country code that does not start with zero, then up to 14 more digits.
 * The ITU maximum is 15 digits including the country code.
 */
const E164_PATTERN = /^\+[1-9]\d{1,14}$/

export function isE164(value: string): value is E164 {
  return E164_PATTERN.test(value)
}

export function assertE164(field: string, value: string): E164 {
  if (!isE164(value)) {
    throw new InvalidInputError(
      field,
      `expected E.164 (for example +919876543210), received ${JSON.stringify(value)}`,
    )
  }
  return value
}

/**
 * The last `digits` digits, for reading a number back to a caller without saying the
 * whole thing out loud on a line that may be recorded.
 */
export function lastDigits(phone: E164, digits = 4): string {
  return phone.slice(-digits)
}
