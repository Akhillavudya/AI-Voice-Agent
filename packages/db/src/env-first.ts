/**
 * Side-effect module: loads the workspace `.env` before anything else evaluates.
 *
 * `client.ts` constructs a PrismaClient at module scope, and PrismaClient reads
 * DATABASE_URL when it is constructed. ESM evaluates imports in source order, so an
 * entrypoint that needs the .env loaded first imports *this* first:
 *
 *     import '@nova/db/env-first'      // must be the first import
 *     import { prisma } from '@nova/db'
 *
 * Only entrypoints without a framework of their own need it — the seed script and the
 * test setup. Next.js, Fastify's boot file, and the worker each load their own.
 */

import { loadNearestEnvFile } from '@nova/config/env'

loadNearestEnvFile()
