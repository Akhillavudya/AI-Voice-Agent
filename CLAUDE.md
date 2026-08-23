# CLAUDE.md — Nova Reception

Read `MASTER-PLAN.md` before doing anything. It is the source of truth.
If this file and MASTER-PLAN.md conflict, MASTER-PLAN.md wins.

## What we're building

A multi-tenant AI phone receptionist SaaS for local businesses in India.
Inbound calls only. The AI answers, uses tools against a real database, books
appointments, captures leads, and transfers to humans.

## Non-negotiables

1. **TypeScript strict. No `any`. No `@ts-ignore`.** If types fight you, the design
   is wrong — fix the design.
2. **Every function that touches tenant data takes `businessId` as its first argument.**
   No exceptions. The AI agent can never supply a `business_id`; it is injected
   server-side.
3. **The agent never states a business fact that did not come from a tool result.**
   Not prices, not hours, not availability, not policies.
4. **`packages/core` imports no framework and no concrete provider.** Pure logic,
   interfaces injected. This is what makes tests fast and mock mode real.
5. **Mock mode must always work.** `PROVIDER_MODE=mock` + `pnpm dev` gives a fully
   functional app with zero API keys, including simulated voice calls. If you break
   mock mode, you broke the build.
6. **Never commit secrets.** `.env.example` gets placeholders only.
7. **Zod at every boundary:** HTTP request bodies, tool arguments, tool results,
   webhook payloads, environment variables.
8. **Money is integer minor units.** Phone numbers are E.164. Timestamps are
   `timestamptz` in UTC, rendered in `businesses.timezone`.

## Workflow rules

- Work in the phase you were given. Do not build ahead.
- Before writing a file, state in one line what it does and why it exists.
- After each logical unit, run `pnpm typecheck && pnpm test`. Fix before continuing.
- Write the test with the code, not after the phase.
- If a decision isn't covered by MASTER-PLAN.md, ask rather than assume — but only
  for decisions that are expensive to reverse. Make small calls yourself and note them.
- If something in MASTER-PLAN.md turns out to be wrong or infeasible, say so and
  propose the alternative. Do not silently work around it.

## Code conventions

```
Files          kebab-case.ts
Components     PascalCase.tsx
DB tables      snake_case plural
Prisma models  PascalCase singular
Errors         typed error classes, never bare strings
API responses  { data } | { error: { code, message } }
Tool results   { ok: true, data } | { ok: false, code, message, retryable }
Server actions preferred for dashboard mutations; REST routes for external/webhooks
```

## Directory rules

```
apps/web        Next.js. Marketing, dashboard, REST API, webhooks. Deploys to Vercel.
apps/voice      Fastify + ws. Persistent process. NEVER deploy this to serverless.
apps/worker     BullMQ jobs.
packages/core   Business logic. No React, no Next, no Fastify, no Prisma client
                construction (takes a client), no provider implementations.
packages/agent  Tool schemas, executor, prompt builder, eval harness.
packages/providers  Interfaces + implementations + mocks. One folder per concern.
packages/db     Prisma schema, migrations, seed, withTenant().
```

## Testing expectations

- Availability logic: unit tested, including DST, holidays, buffers, time-off,
  min-notice, and end-of-day boundaries.
- Tenant isolation: an integration test where business A tries to read business B's
  data and gets **not-found** (not forbidden — forbidden leaks existence).
- Double-booking: a concurrency test asserting Postgres raises `23P01`.
- Agent: eval scenarios assert on **tool calls made and resulting DB state**,
  never on the exact wording of a reply.

## When you finish a phase

Print:
1. What was built
2. What was deliberately left out and why
3. Any deviation from MASTER-PLAN.md, with reasoning
4. The exact commands to verify it works
5. What Phase N+1 should start with

Then stop. Wait for the next phase prompt.
