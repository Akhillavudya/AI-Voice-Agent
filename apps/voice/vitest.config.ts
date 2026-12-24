import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    // A call is a real conversation against a real database. Six seconds is not enough.
    testTimeout: 60_000,
    hookTimeout: 30_000,
    // One server, one Postgres, one port at a time.
    fileParallelism: false,
  },
})
