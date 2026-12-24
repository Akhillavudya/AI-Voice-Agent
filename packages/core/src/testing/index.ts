/**
 * In-memory implementations of every port in `../ports`.
 *
 * These live in `src/` rather than `tests/` because two things outside the test suite
 * need them: the eval harness in `packages/agent` (MASTER-PLAN 9.2 runs the *real* tool
 * layer against a seeded world, and in mock mode that world is this one) and
 * `PROVIDER_MODE=mock`, which CLAUDE.md rule 5 says must give a fully functional product
 * with zero API keys and no database.
 *
 * They are still test doubles, so they are behind a subpath export (`@nova/core/testing`)
 * and never re-exported from the package root. Nothing on a real call path may import
 * this module.
 */

export * from './fakes'
