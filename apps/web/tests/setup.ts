/**
 * Auth tests run against the same real Postgres the db package uses. bcrypt, single-use
 * tokens, and session rows are the things under test; a mock of any of them would only
 * test the mock.
 */

import { loadNearestEnvFile } from '@nova/config/env'

loadNearestEnvFile()

if (!process.env['DATABASE_URL']) {
  throw new Error(
    'DATABASE_URL is not set. These tests need a real Postgres:\n' +
      '  docker compose up -d && pnpm --filter @nova/db db:setup',
  )
}

process.env['APP_URL'] ??= 'http://localhost:3000'
