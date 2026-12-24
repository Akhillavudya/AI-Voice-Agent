import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // The golden set runs the real tool layer against an in-memory world: no database, no
    // network, no API key. A scenario that takes seconds is a bug in the policy, not a
    // slow dependency.
    testTimeout: 10_000,
  },
})
