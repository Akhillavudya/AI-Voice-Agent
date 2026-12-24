/**
 * Vitest setup. Runs before any test module is imported, which is the only window in
 * which DATABASE_URL is still settable: `@nova/db`'s client is built at module scope.
 *
 * These tests talk to a real Postgres on purpose. "Book a real appointment, see the row
 * in Postgres" is Phase 4's first verification line, and there is no faking a GiST
 * exclusion constraint, an RLS policy, or a generated column — a fake would only test
 * the fake.
 */

import { loadNearestEnvFile } from '@nova/config'

loadNearestEnvFile()

if (process.env['DATABASE_URL'] === undefined) {
  throw new Error(
    'DATABASE_URL is not set. apps/voice tests need a real Postgres:\n' +
      '  docker compose up -d && pnpm --filter @nova/db db:setup',
  )
}

// Mock mode with a real database: no API keys, no telephony account, real rows.
process.env['PROVIDER_MODE'] = 'mock'
process.env['NODE_ENV'] = 'test'
