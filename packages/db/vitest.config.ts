import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    // One shared Postgres. Files that create and drop tenants in parallel would still
    // be correct — every fixture is tenant-scoped — but a failure would be far harder
    // to read, and the suite takes seconds either way.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
