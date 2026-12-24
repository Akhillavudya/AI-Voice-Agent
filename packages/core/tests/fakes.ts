/**
 * Moved to `src/testing/fakes.ts` in Phase 3 so `packages/agent`'s eval harness can run
 * the real tool layer against the same in-memory world these tests use. Re-exported here
 * so every existing import in this directory keeps working.
 */

export * from '../src/testing/fakes'
