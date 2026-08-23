/**
 * Password hashing. bcryptjs, cost 12.
 *
 * bcryptjs rather than the native `bcrypt`: no build toolchain, and it runs on Vercel's
 * Node runtime without a native binary. Cost 12 is roughly 250ms on the hardware this
 * ships to — slow enough to matter to an attacker with the hash table, fast enough that
 * a login does not feel broken.
 */

import { compare, hash } from 'bcryptjs'

const COST = 12

/**
 * A bcrypt hash of a value nobody knows, used to spend the same ~250ms verifying a
 * password for an email that has no account as for one that does. Without it, response
 * time alone tells an attacker which emails are registered.
 */
const DUMMY_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEe.7g1ZQ1yQZ5EW0k1pDNvNfjS.M6Xz9tS'

export async function hashPassword(plain: string): Promise<string> {
  return hash(plain, COST)
}

export async function verifyPassword(plain: string, hashed: string | null): Promise<boolean> {
  if (hashed === null) {
    // OAuth-only account, or no such user. Burn the same time and then say no.
    await compare(plain, DUMMY_HASH)
    return false
  }
  return compare(plain, hashed)
}
