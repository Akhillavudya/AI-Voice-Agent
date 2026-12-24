/**
 * The in-memory world, behind `@nova/agent/testing`.
 *
 * Used by the eval harness, by the `agent:chat` CLI in mock mode, and by this package's
 * own tests. Never imported from a real call path.
 */

export * from './repositories'
export * from './world'
