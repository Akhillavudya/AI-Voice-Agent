# Nova Reception

**An AI phone receptionist for local businesses in India.**

A phone number that answers, understands, and **writes to a database**. It books
appointments against a real calendar, captures leads, answers questions from the
business's own knowledge base, and transfers to a human when it should. Multi-tenant, so
one login can run one salon or forty.

Everything else — dashboard, marketing site, analytics — is packaging around that one
loop. If the booking loop is not correct, nothing else matters.

---

## Run it in mock mode

Three commands. **Zero API keys.**

```bash
pnpm install
pnpm setup:mock      # copies .env.example → .env, applies the schema, seeds a demo tenant
pnpm dev
```

Then open <http://localhost:3000>.

`PROVIDER_MODE=mock` — the default in `.env.example` — resolves every external dependency
to a mock implementation that actually works: telephony, speech, LLM, email, billing, and
storage. Once Phase 4 lands, `/dev/call` gives you a mic button that opens the same
WebSocket a real phone call would, so you can talk to the agent and watch it book a real
row in Postgres without owning a phone number.

**The only external thing you need is Postgres 16**, with the `btree_gist` and `vector`
extensions available:

```bash
docker run -d --name nova-pg -p 5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=nova \
  pgvector/pgvector:pg16
```

That matches the `DATABASE_URL` default in `.env.example`.

> **Current status: Phase 0 (architecture and scaffolding).**
> `pnpm install` and `pnpm typecheck` work today. `pnpm env:check` works and is worth
> running. `setup:mock` and `dev` are stubs until Phase 1 lands the schema and Phase 5
> lands the app — the scripts print what they will do. See [Build phases](#build-phases).

### Check your environment at any time

```bash
pnpm env:check
```

Validates `.env` against the Zod schema in `packages/config/src/env.ts` and prints every
problem at once, rather than failing on the first request that happens to need a key.
Requirements are conditional on the providers you selected, so mock mode demands nothing
and `PROVIDER_MODE=live` demands exactly the keys your chosen providers need.

---

## How it works

```
Caller dials a +91 number
   │
   ▼  Exotel Voicebot Applet
apps/web   answers the webhook, resolves the number → tenant, checks the spend guard,
           creates the call row, mints a 60-second JWT, returns a wss:// URL
   │
   ▼  bidirectional WebSocket, 8 kHz audio, ~50 frames/sec each way
apps/voice CallSession · SpeechEngine · ToolExecutor
   │
   ▼  no HTTP hop — imports the domain logic directly
packages/core → PostgreSQL
           availability in < 50 ms · slot holds · booking guarded by a Postgres
           exclusion constraint, so a double-booking is impossible rather than unlikely
```

The whole design turns on one question:

> The AI offered a 3:30 PM slot. The caller said "yes" 18 seconds later.
> In those 18 seconds, someone else booked 3:30. What happens?

Nothing bad — because 3:30 was never free during those 18 seconds. See
[docs/DATABASE.md](docs/DATABASE.md) §5.

---

## Repository layout

```
apps/
  web/         Next.js 15 — marketing, dashboard, REST API, webhooks   → Vercel
  voice/       Fastify + ws — media streaming, agent runtime           → Railway
  worker/      BullMQ — summaries, sweepers, retention, digests        → Railway
packages/
  db/          Prisma schema, migrations, seed, withTenant()
  core/        Business logic. Zero framework imports, interfaces injected
  agent/       Tool schemas, ToolExecutor, prompt builder, eval harness
  providers/   telephony · speech · llm · notify · billing · storage
               (interface + implementations + a mock that actually works)
  ui/          Shared shadcn/ui components
  config/      Zod-validated env, tsconfig presets, ESLint config
docs/          The documents below
```

**Two deployables, always.** A Vercel function cannot hold a live phone call — it is a
request/response model with no inbound WebSocket server and an execution-time cap, and a
media session is nothing but in-process state. `apps/voice` is a persistent Node process
and must never be deployed to serverless. The reasoning is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §2.

---

## Documentation

| Document                                     | What is in it                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [MASTER-PLAN.md](MASTER-PLAN.md)             | **The source of truth.** Product decisions, stack, data model, agent design, economics                                         |
| [CLAUDE.md](CLAUDE.md)                       | Non-negotiables and conventions for anyone (human or model) writing code here                                                  |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System diagram, the two-deployable split, dashboard request lifecycle, full inbound-call lifecycle from PSTN to database write |
| [docs/DATABASE.md](docs/DATABASE.md)         | Every table, column, index, and foreign key. The `btree_gist` exclusion constraint and the slot-hold pattern, with SQL         |
| [docs/AGENT.md](docs/AGENT.md)               | Tool catalogue with full Zod schemas, the system prompt template, the tool execution contract, the failure ladder              |
| [docs/VOICE.md](docs/VOICE.md)               | `SpeechEngine` and `TelephonyProvider`, Exotel AgentStream frame format, resampling, barge-in, the latency budget              |
| [docs/COMPLIANCE.md](docs/COMPLIANCE.md)     | DPDP consent model, `consent_events` and why the notice-text hash matters, retention, erasure behaviour                        |
| [docs/DECISIONS.md](docs/DECISIONS.md)       | ADR log — monorepo layout, no NestJS, Exotel over Twilio, realtime S2S first, pgvector                                         |

---

## Commands

| Command          | What it does                                           |
| ---------------- | ------------------------------------------------------ |
| `pnpm install`   | Install everything                                     |
| `pnpm typecheck` | `tsc --noEmit` across all 9 packages                   |
| `pnpm lint`      | ESLint (flat config, shared from `packages/config`)    |
| `pnpm test`      | Unit and integration tests                             |
| `pnpm format`    | Prettier, write                                        |
| `pnpm env:check` | Validate `.env` without booting anything. Run it in CI |
| `pnpm dev`       | All apps in watch mode                                 |
| `pnpm build`     | Build all apps                                         |

Task fan-out uses `pnpm -r`, which follows the workspace dependency topology.
Turborepo is configured in `turbo.json` and available as `pnpm turbo:typecheck` /
`pnpm turbo:build` for cached runs — see the note at the end of
[ADR-001](docs/DECISIONS.md#adr-001) for why it is not the default path right now.

---

## Non-negotiables

Full list in [CLAUDE.md](CLAUDE.md). The ones that shape everything else:

1. **TypeScript strict. No `any`. No `@ts-ignore`.** If types fight you, the design is
   wrong.
2. **Every function that touches tenant data takes `businessId` as its first argument.**
   The AI can never supply a `business_id` — it is not a parameter of any tool, it is
   injected server-side.
3. **The agent never states a business fact that did not come from a tool result.** Not
   prices, not hours, not availability, not policies.
4. **`packages/core` imports no framework and no concrete provider.** This is what makes
   the tests fast and mock mode real.
5. **Mock mode must always work.** If you break it, you broke the build.
6. **Money is integer minor units. Phone numbers are E.164. Timestamps are `timestamptz`
   in UTC**, rendered in `businesses.timezone`.

---

## Build phases

One at a time. Verify each before starting the next — a broken foundation compounds.
Prompts are in [Prompt.md](Prompt.md).

| Phase | Scope                                                                                | Status   |
| ----- | ------------------------------------------------------------------------------------ | -------- |
| **0** | Architecture docs + monorepo skeleton                                                | **done** |
| 1     | Prisma schema, exclusion constraint, RLS, `withTenant`, Auth.js, seed                | next     |
| 2     | `packages/core` — availability, holds, booking, and their tests                      |          |
| 3     | `packages/agent` — tools, executor, prompts, 30 eval scenarios (text only, no audio) |          |
| 4     | `apps/voice` — mock provider first, then Exotel, realtime engine, barge-in           |          |
| 5     | `apps/web` — marketing, onboarding, dashboard, billing, agency mode                  |          |
| 6     | Hardening — security, observability, jobs, retention, load test, runbook             |          |

Phase 3 runs entirely in text on purpose. If the agent is not correct without audio,
adding audio only hides the bugs.

---

## Licence

Proprietary. All rights reserved.
