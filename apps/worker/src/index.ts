/**
 * apps/worker — BullMQ jobs: post-call summary and intent classification, hold
 * sweeper, stuck-call watchdog, usage rollups, retention deletion, daily digest.
 *
 * Phase 6 builds this. Deploys alongside apps/voice, never to serverless.
 */

export const SERVICE_NAME = 'nova-worker' as const
