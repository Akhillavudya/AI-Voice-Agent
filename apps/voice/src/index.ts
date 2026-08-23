/**
 * apps/voice — the media server. Fastify + ws, one long-lived Node process.
 *
 * NEVER deploy this to serverless. A call is a bidirectional WebSocket held open
 * for 2-10 minutes at ~50 frames/sec each way. See docs/ARCHITECTURE.md section 2.
 *
 * Phase 4 builds this. The entrypoint will start with assertEnv() so a
 * misconfigured process dies before it can answer a phone.
 */

export const SERVICE_NAME = 'nova-voice' as const
