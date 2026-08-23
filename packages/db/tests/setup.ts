/**
 * Vitest setup. Runs before any test module is imported, which is the only window in
 * which DATABASE_URL can still be put in place: `client.ts` constructs the Prisma client
 * at module scope.
 *
 * These tests talk to a real Postgres. There is no mocking a GiST exclusion constraint,
 * a generated column, or an RLS policy — a fake would only ever test the fake.
 */

import { loadNearestEnvFile } from '@nova/config/env'

loadNearestEnvFile()

if (!process.env['DATABASE_URL']) {
  throw new Error(
    'DATABASE_URL is not set. These tests need a real Postgres:\n' +
      '  docker compose up -d && pnpm --filter @nova/db db:setup',
  )
}
