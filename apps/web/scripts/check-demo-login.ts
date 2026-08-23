/**
 * Proves the seeded demo credentials actually sign in — the seed writes the hash, the
 * auth code reads it, and nothing but a real round trip catches a mismatch between them.
 *
 *   pnpm --filter @nova/web tsx scripts/check-demo-login.ts
 */

import { loadNearestEnvFile } from '@nova/config/env'

loadNearestEnvFile()

const { signInWithPassword, signOut } = await import('../src/auth/account')
const { prisma } = await import('@nova/db')

const result = await signInWithPassword({
  email: 'owner@luxefitness.in',
  password: 'nova-demo-1234',
})
console.warn('signed in as the seeded owner; session', result.session.sessionToken.slice(0, 8))

await signOut(result.session.sessionToken)
console.warn(
  'signed out; sessions left:',
  await prisma.session.count({ where: { userId: result.userId } }),
)

await prisma.$disconnect()
