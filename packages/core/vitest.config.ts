import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    benchmark: { include: ['bench/**/*.bench.ts'] },
    // Nothing in this package touches a database, a network, or a clock it did not
    // create. If a test here is slow, that is the finding.
    testTimeout: 5_000,
  },
})
