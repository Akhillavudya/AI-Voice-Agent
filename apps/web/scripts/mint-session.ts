/**
 * Prints a fresh session cookie value for a seeded user, so the dashboard gate can be
 * exercised with curl without driving a browser through the sign-in form.
 *
 * Development affordance only. It creates exactly the row `signInWithPassword` creates.
 *
 *   pnpm --filter @nova/web tsx scripts/mint-session.ts owner@luxefitness.in
 */

import { loadNearestEnvFile } from '@nova/config/env'

loadNearestEnvFile()

const { prisma } = await import('@nova/db')
const { createSession } = await import('../src/auth/session')

const email = process.argv[2] ?? 'owner@luxefitness.in'

const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })
const session = await createSession(user.id)

console.warn(session.sessionToken)

await prisma.$disconnect()
