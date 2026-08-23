# DECISIONS.md

Architecture Decision Records. One entry per decision that would be expensive to
reverse.

Format: Context (the forces), Decision (what we do), Consequences (what we accept),
Alternatives (what we rejected and why), Revisit when (the trigger that reopens it).

A decision with no "revisit when" is a decision nobody will ever dare change.

| #               | Decision                                              | Status   | Date       |
| --------------- | ----------------------------------------------------- | -------- | ---------- |
| [001](#adr-001) | pnpm workspaces + Turborepo monorepo, two deployables | Accepted | 2026-08-23 |
| [002](#adr-002) | No NestJS. Next.js route handlers + a service layer   | Accepted | 2026-08-23 |
| [003](#adr-003) | Exotel over Twilio for India                          | Accepted | 2026-08-23 |
| [004](#adr-004) | Realtime speech-to-speech before a cascaded pipeline  | Accepted | 2026-08-23 |
| [005](#adr-005) | pgvector in the application database, not a vector DB | Accepted | 2026-08-23 |

---

## ADR-001 {#adr-001}

## Monorepo layout: pnpm workspaces + Turborepo, two deployables, source-first packages

**Status:** Accepted · 2026-08-23

### Context

A live phone call is a WebSocket held open for minutes, streaming ~50 audio frames per
second each way. Vercel functions are a request/response model and cannot be the server a
telephony provider dials into (ARCHITECTURE §2.2). So there are at least two runtimes,
non-negotiably: a serverless web app and a persistent media server.

That leaves one real question: **one repository or several?**

The forces:

- Both deployables need identical business logic. A booking made by the AI and a booking
  made from the dashboard must hit the same availability algorithm, the same hold
  semantics, and the same exclusion constraint. Two copies diverge within a month.
- Both need the same Prisma schema and the same generated client.
- The voice worker cannot call the web app over HTTP for domain logic — the latency
  budget forbids it (ARCHITECTURE §2.4). So the shared logic must be _importable_, which
  means a package, which means either a monorepo or a published private registry.
- A publish-and-consume workflow across three services, at this team size, for a product
  changing daily, is friction with no upside.

### Decision

One repository. pnpm workspaces for linking, Turborepo for task orchestration and
caching, with the layout in MASTER-PLAN 2.3:

```
apps/       web (Vercel) · voice (Railway) · worker (Railway)
packages/   db · core · agent · providers · ui · config
```

Three rules make it work:

1. **`packages/core` imports no framework and no concrete provider.** Pure logic,
   interfaces injected (CLAUDE.md #4). This is the constraint that lets a Fastify process
   and a Next.js process share it, and it is what makes `PROVIDER_MODE=mock` real rather
   than a pile of `if` statements in the domain layer.
2. **Packages are consumed from source** — `"main": "./src/index.ts"`, no build step
   between them. Typecheck and test run against the source that is actually on disk. Only
   `apps/*` build.
3. **The dependency graph is acyclic and one-directional** (ARCHITECTURE §3). `core` never
   imports `apps`. `db` never imports `core`.

### Consequences

Accepted costs:

- A single CI pipeline runs everything. Turborepo's task graph and cache keep this
  tolerable; without caching a full run gets slow around the 20-package mark, and we are
  at 9.
- Vercel builds the whole repo to deploy `apps/web`. Mitigated with `turbo-ignore` so a
  voice-only change does not redeploy the web app.
- Source-first packages mean consumers need transpilation of workspace code
  (`transpilePackages` in Next, `tsx`/`tsc` elsewhere). Cheap, and it buys instant
  cross-package navigation and no stale `dist/`.
- One version number for everything. Fine — nothing here is published.

Gained:

- Renaming a field in the Prisma schema breaks typecheck in every consumer in one
  command, before merge.
- The eval harness (Phase 3) can import the _real_ tool layer and the _real_ core, and
  run against a seeded database with no network. That is only possible because they are
  importable packages, not services.

### Alternatives rejected

| Alternative                              | Why not                                                                                                                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Separate repos + private npm registry    | A schema change becomes: publish, bump, install, PR, in three repos. For a two-service product changing daily this is pure tax.                                                              |
| One repo, no workspaces (`src/` folders) | No enforced boundaries. `core` would import Next within a week, and then the voice worker cannot use it. The boundary is the whole point.                                                    |
| Nx instead of Turborepo                  | More capable, more configuration, more concepts. Turborepo's model — scripts in `package.json`, a task graph, a cache — is the whole tool. Nx earns its complexity at a scale we are not at. |
| Bun workspaces                           | Attractive, but Prisma and the telephony/audio ecosystem are best-tested on Node. Not a place to spend novelty budget.                                                                       |

### Revisit when

- The repo passes ~25 packages or CI exceeds 15 minutes with a warm cache → consider
  splitting `apps/voice` out with `packages/*` published internally.
- A second team owns the voice worker exclusively → repo boundaries start matching team
  boundaries and the calculus changes.

### Note on the current environment

Turborepo is configured (`turbo.json`) and installed, but on the primary development
machine `turbo.exe` cannot be executed (`Access is denied`, reproducible after copying the
binary outside the project — an antivirus/policy block, not a configuration problem). The
root `typecheck`/`lint`/`test`/`build` scripts therefore fan out with `pnpm -r`, which
respects the same workspace topology and needs no native binary. `turbo:typecheck` and
`turbo:build` remain for cached runs once the binary is allowed. This changes nothing
architecturally; it is recorded here so the next person does not think the config is dead.

---

## ADR-002 {#adr-002}

## No NestJS. Next.js route handlers and server actions over a plain service layer

**Status:** Accepted · 2026-08-23

### Context

The instinct on a project of this shape is a dedicated API service — NestJS, Express with
a layered architecture, or similar — with the Next.js app as a thin client. The arguments
for it are real: dependency injection, decorators, a module system, guards and pipes,
opinionated structure, and a clean separation between "the API" and "the web app".

But look at who actually calls the domain logic here:

| Caller              | How it reaches domain logic                                                      |
| ------------------- | -------------------------------------------------------------------------------- |
| Dashboard mutations | Next.js **server actions** — same process                                        |
| Dashboard reads     | React Server Components — same process                                           |
| Telephony webhooks  | Next.js route handlers — same process                                            |
| Billing webhooks    | Next.js route handlers — same process                                            |
| **The AI agent**    | **`apps/voice` importing `packages/core` directly** — different process, no HTTP |
| Jobs                | `apps/worker` importing `packages/core` — different process, no HTTP             |
| Public REST API     | does not exist in v1                                                             |

The single highest-volume, most latency-sensitive consumer — the voice worker — **must
not** go over HTTP (ARCHITECTURE §2.4). So a dedicated API service would be an HTTP
façade in front of logic that the most important caller bypasses entirely. It would exist
to serve the dashboard, which is already running in the same process as the code.

### Decision

No separate API application. The layering is:

```
route handler / server action     HTTP + auth + Zod + shape the response
        │
        ▼
packages/core service function    businessId first, pure logic, injected interfaces
        │
        ▼
packages/db repository            withTenant(), Prisma, SQL
```

Dependency injection is **function arguments**. A core function that needs to send an
email takes a `NotificationProvider`. There is no container, no decorator, no module
graph — because there is no runtime that needs to resolve them.

Conventions do the work a framework would (CLAUDE.md):

- `{ data } | { error: { code, message } }` for every API response
- typed error classes, never bare strings
- Zod at every boundary
- server actions for dashboard mutations, REST routes for external and webhook traffic
- `businessId` as the first argument of every tenant-touching function

### Consequences

Accepted:

- No DI container. If a service function grows six injected dependencies, that is a
  design smell to fix, not a container to install.
- Less structural guidance for a new contributor. Countered by these docs and by the fact
  that `packages/core` has exactly one shape.
- If a public REST API is ever needed, it is new route handlers over the same core
  functions — additive, not a rewrite.

Gained:

- One deploy, one auth model, one set of types end to end. No DTO layer translating
  between an API's types and the frontend's.
- Server actions give CSRF protection, progressive enhancement, and typed
  client-to-server calls with no client generation step.
- Roughly a whole application's worth of code that does not exist.
- MASTER-PLAN 1.4 lists this cut with "Never, probably". Agreed.

### Alternatives rejected

| Alternative                           | Why not                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| NestJS API service                    | An HTTP hop the primary consumer skips. Adds a deploy, a network boundary, DTOs, and a DI container to a codebase whose dependency count per function is ~2. |
| tRPC                                  | Solves typed client↔server calls, which server actions already solve here. Adds a router layer for a benefit we get for free.                                |
| Domain logic inside `apps/web`        | Then `apps/voice` cannot import it — the exact trap that forces the HTTP hop. `packages/core` exists precisely so it is importable by both.                  |
| Fastify serving the dashboard API too | Doubles the surface that needs auth, sessions, and CSRF, to save nothing. `apps/voice` handles WebSockets and health checks only.                            |

### Revisit when

- A public/partner REST API with third-party consumers becomes a product requirement →
  it may deserve its own app with its own versioning and rate limits.
- `packages/core` functions routinely need five or more injected dependencies → the
  domain has grown structure that a container would genuinely help with.

---

## ADR-003 {#adr-003}

## Exotel over Twilio for the Indian market

**Status:** Accepted · 2026-08-23

### Context

The target market is Indian tier-1/tier-2 service businesses: salons, dental clinics,
gyms, physiotherapy, diagnostic labs (MASTER-PLAN 1.2). The product is a phone number
that answers.

**A local salon needs a local `+91` number their customers will dial.** Not a toll-free
number, not an international number — the number on their Google Business Profile, their
shopfront, and their WhatsApp status.

Twilio's published India voice guidelines list **domestic inbound and domestic outbound as
N/A**. Only toll-free numbers are reachable from within India, and outbound calls to
Indian numbers can only originate from non-Indian numbers. That is not a pricing
inconvenience or a paperwork delay; it makes the core product impossible on Twilio for
this market.

Twilio remains the obvious choice for the secondary international market (US/UK/AU).

### Decision

**Exotel is the default and the first implementation.** Media streaming via the App Bazaar
flow → **Voicebot Applet**, a bidirectional WebSocket carrying 8 kHz mono PCM (slin),
base64-encoded, sent back in ~100 ms chunks that are multiples of 320 bytes and under
100 KB (VOICE.md §2).

Every provider sits behind `TelephonyProvider` (VOICE.md §1.2), and the implementation
order is deliberate:

1. **`MockTelephonyProvider` first.** A browser page with a mic button that opens the same
   WebSocket with the same frame envelope. 95 % of agent development happens here, for
   free, without a phone.
2. `ExotelProvider` — India, the shipping path.
3. `PlivoProvider` — India + international, the hedge.
4. `TwilioProvider` — the international market.

Exotel's AgentStream carries the caller's `From`/`To` in the `start` message, so basic
dial-in needs no separate lookup server.

### Consequences

Accepted:

- **AgentStream access is enabled per account and is not self-serve. Request it early.**
  This is a _schedule_ risk, not a technical one, and it is the single most likely cause
  of Phase 4 slipping. It is why the mock provider is built first — development does not
  block on the account.
- Exotel's developer experience, docs, and status transparency are weaker than Twilio's.
  Budget time for support tickets.
- slin at 8 kHz means resampling on the critical path in both directions (VOICE.md §3).
  Twilio and Plivo use μ-law, which is a different decode but the same problem.
- Provider-specific KYC and number-provisioning paperwork per tenant. Onboarding cannot
  be fully self-serve for the phone-number step; design for that rather than fighting it.

Gained:

- A real `+91` local number, which is the product.
- Domestic call rates rather than international.
- Documented bidirectional streaming built for exactly this use case.
- A provider-agnostic interface, so the international market is a config change.

### Alternatives rejected

| Alternative                                 | Why not                                                                                                                                                                                                                       |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Twilio only                                 | Cannot supply a domestic Indian inbound number. Ends the discussion for the primary market.                                                                                                                                   |
| Twilio toll-free in India                   | Callers must dial a 1800 number for a neighbourhood salon. Nobody does this. Also more expensive per minute, borne by the business.                                                                                           |
| Plivo as default                            | Genuinely viable, and it stays as the hedge. Exotel's Voicebot Applet is purpose-built for this pattern and better documented for it. Reversing this is a provider swap, not a rewrite — which is the point of the interface. |
| SIP trunk + self-hosted Asterisk/FreeSWITCH | Cheapest per minute at scale and complete control. Also a full telephony operations practice — media servers, NAT, codecs, carrier relationships, on-call. Wrong problem to own at v1. Revisit at volume.                     |
| Knowlarity / MyOperator / Ozonetel          | Serve this market. Streaming support for AI agents is less mature or less documented. Reassess if Exotel disappoints.                                                                                                         |

### Revisit when

- Exotel AgentStream access is refused or delayed past the Phase 4 window → promote Plivo
  to default. The interface makes this days, not weeks.
- The international market exceeds ~30 % of revenue → Twilio stops being an afterthought
  and gets first-class test coverage.
- Monthly telephony spend crosses the point where a SIP trunk plus an operations hire is
  cheaper → model it honestly, including the on-call cost.

---

## ADR-004 {#adr-004}

## Realtime speech-to-speech for v1, cascaded pipeline in Phase 5

**Status:** Accepted · 2026-08-23

### Context

Two ways to build a voice agent:

**A. Realtime speech-to-speech.** One WebSocket to one model (OpenAI Realtime,
`gpt-realtime` family). Audio in, audio out. The model handles voice activity detection,
endpointing, barge-in, and tool calling internally.

**B. Cascaded.** `STT → LLM → TTS`, orchestrated yourself. Three vendors, three latency
budgets, and turn-taking is your problem.

The forces:

- The hardest engineering problem in a voice agent is **turn-taking** — deciding when the
  caller has finished, handling interruptions, not talking over people, not leaving dead
  air. It is subtle, it is where the product feels human or robotic, and it takes months
  to get right.
- The latency budget is 800 ms P50 (VOICE.md §6). A cascaded pipeline adds a hop and a
  buffer per stage.
- Cost, from published rates: `gpt-realtime` audio is billed per million audio tokens,
  with the mini tier substantially cheaper. Real-world reports cluster around
  **$0.05–$0.11/min with prompt caching working**, and reach **$0.18–$0.46/min uncached on
  long calls**, because each turn reprocesses growing context. Cascaded is cheaper per
  minute and more predictable.
- v1 is **English + Hinglish** (MASTER-PLAN 1.4). Broader Indian-language coverage is
  explicitly deferred.

### Decision

**Ship `RealtimeS2SEngine` in TypeScript for v1.** Keep `SpeechEngine` clean enough that a
cascaded implementation — including a Python Pipecat worker — drops in behind it later
(VOICE.md §1.3).

The reasoning is scope, not preference: realtime S2S collapses four components into one
and removes turn-taking from our scope entirely. That is the difference between shipping
this quarter and shipping next year, and turn-taking is a problem where the vendor's
version is currently better than what we would write.

Cost is managed rather than accepted:

- prompt caching on, verified, and measured
- context trimmed to the last N turns plus a running summary
- system prompt under 800 tokens — services, hours, and FAQs are tools, not prompt text
  (AGENT.md §1)
- per-tenant spend caps and a 15-minute hard call cap (MASTER-PLAN 6.4)
- cost per call instrumented from day one and shown on the admin dashboard

That 4× spread between cached and uncached is not an optimisation detail; it is the
difference between ~52 % gross margin and negative.

### Consequences

Accepted:

- **Vendor concentration.** OpenAI holds ASR, dialogue, and TTS. An outage is a total
  voice outage — mitigated only by failure-ladder levels 4–6 (transfer, voicemail, static
  audio), not by a hot swap.
- **Less control.** Cannot swap in a better TTS voice or a cheaper LLM independently.
- **Cost variance.** Priced per audio token on growing context. Caps and caching are
  mandatory, not optional.
- **Language ceiling.** English and code-mixed Hinglish. Assamese, Bengali, Tamil are out
  of reach until Phase 5.
- **Call audio leaves India** (COMPLIANCE §8). Some tenants will refuse this.

Gained:

- Turn-taking, VAD, endpointing, and barge-in solved by the vendor.
- Fewer moving parts inside the latency budget.
- Genuine emotional prosody — the model hears tone and answers in kind, which a cascade
  loses at the STT boundary.
- Phase 4 becomes achievable.

### The Phase 5 plan

For Indian languages the cascade is the better stack, and specifically:

- **Sarvam AI Saaras** (STT) — 22 Indian languages with real code-mixing rather than
  language switching, telephony-grade noisy audio, sub-150 ms time-to-first-token,
  OpenAI-compatible APIs.
- **Sarvam Bulbul** (TTS) — 11 languages, sub-250 ms streaming, native 8 kHz telephony
  output, which removes a resampling stage.
- For English: Deepgram (STT) + Cartesia or ElevenLabs (TTS) + a mini-tier GPT.

**Do not write the orchestration.** Use **Pipecat** — it has native Exotel and Plivo
transports and solves VAD, interruption handling, and endpointing. It is Python, which
makes `apps/voice` polyglot. Accept that trade in Phase 5 rather than spending two months
reimplementing turn detection in TypeScript.

A Sarvam-based cascade also answers the data-residency objection: audio stays in India.
That may end up being the commercial reason for Phase 5 rather than cost or languages.

### Alternatives rejected

| Alternative                    | Why not                                                                                                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cascaded from day one          | Turn-taking is months of work, and the result would be worse than the vendor's. Correct destination, wrong starting point.                                                             |
| Pipecat in Python from day one | Makes `apps/voice` polyglot immediately, splits the type system, and doubles the deployment story before the agent is even correct in text.                                            |
| LiveKit Agents / Vapi / Retell | Faster to a demo. Give away the tool-execution layer and the tenant boundary — the two things that are actually the product. Also margin, also lock-in at the layer that matters most. |
| Gemini Live / other S2S        | Reassess at Phase 5. Same architecture, different `SpeechEngine`; the interface is the hedge.                                                                                          |

### Revisit when

- Measured cost exceeds ₹5.50/min all-in at steady state → cascade for cost.
- A tenant needs a language outside English/Hinglish → cascade for coverage.
- A tenant contractually requires audio to stay in India → cascade for residency.
- Turn-taking quality on the realtime engine regresses and the vendor is unresponsive →
  cascade for control.

Any one of these is sufficient. The interface exists so that none of them is a rewrite.

---

## ADR-005 {#adr-005}

## pgvector in the application database, not a dedicated vector DB

**Status:** Accepted · 2026-08-23

### Context

`search_knowledge` does semantic search over each tenant's FAQs and policies
(AGENT.md §2.5). That needs embeddings and a nearest-neighbour search.

The realistic data volume:

| Scale                | Knowledge entries per tenant | Total vectors at 50 tenants |
| -------------------- | ---------------------------- | --------------------------- |
| Typical              | 10–40                        | ~1,000                      |
| Heavy tenant         | 200–500                      | —                           |
| Pessimistic v1 total | —                            | **< 25,000**                |

Twenty-five thousand vectors is a rounding error. Postgres will do an exact
nearest-neighbour scan over the few dozen rows _within one tenant_ faster than a network
round trip to a hosted vector service.

The queries are always tenant-scoped. There is no cross-tenant search, ever — that is the
central security property of the whole product (DATABASE.md §6). So the working set per
query is one tenant's entries, not the global corpus.

### Decision

`pgvector` in the same PostgreSQL instance. One column on `knowledge_entries`:

```sql
CREATE EXTENSION IF NOT EXISTS vector;

-- knowledge_entries.embedding vector(1536)
CREATE INDEX knowledge_embedding_idx
  ON knowledge_entries USING hnsw (embedding vector_cosine_ops);
```

The HNSW index is created even though sequential scan within a tenant would suffice
today. It costs nothing at this size and avoids a migration when a tenant uploads 500
policy paragraphs.

Retrieval is hybrid: vector similarity plus a `pg_trgm` lexical match, fused, with a
relevance floor. Below the floor, `search_knowledge` returns `no_confident_match: true`
and the agent says it does not know (AGENT.md §2.5). **A confident wrong answer is worse
than "I'll connect you to the team"** — for a receptionist quoting policy, precision
beats recall.

### Consequences

Accepted:

- Embedding writes are in the same transaction as the row, so a slow embedding API call
  can hold a lock. Mitigated: embeddings are generated in `apps/worker`, not in the
  request path; the row is written first with `embedding = NULL` and backfilled.
- `vector(1536)` fixes the dimension at migration time. Changing `EMBEDDING_MODEL` to a
  different width is a migration plus a re-embed of every row. `.env.example` says so.
- pgvector's index build and query performance are behind purpose-built engines at
  millions of vectors. Irrelevant at 25,000; decisive at 25,000,000.
- Neon must have `pgvector` available. It does.

Gained:

- **The tenant boundary is free.** `WHERE business_id = …` under RLS applies to vector
  search exactly as it applies to everything else. With an external vector DB, tenant
  isolation becomes a second, independently-implemented, independently-breakable security
  boundary in a system whose main security property is tenant isolation. That is the
  strongest argument here and it is not a performance argument.
- One database to back up, restore, and reason about. A knowledge entry and its embedding
  cannot drift apart; there is no sync job, no eventual consistency, no orphaned vector
  for a deleted FAQ.
- Joins. "Find the FAQ, and also its business's timezone and the agent's persona" is one
  query.
- **Erasure works.** DPDP erasure (COMPLIANCE §6) that has to fan out to a second store
  is a compliance liability. `ON DELETE CASCADE` is not.
- One fewer vendor, one fewer key, one fewer thing mocked in `PROVIDER_MODE=mock`.

### Alternatives rejected

| Alternative                                | Why not                                                                                                                                                                                               |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pinecone / Weaviate / Qdrant               | Built for scales three orders of magnitude above ours. Adds a network hop, a vendor, a cost line, a sync problem, and a second tenant-isolation implementation. MASTER-PLAN 1.4 cuts this explicitly. |
| No embeddings at all — keyword search only | Callers ask "do you do anything for back pain" against an FAQ titled "Physiotherapy sessions". Lexical alone misses it. Hybrid retrieval needs both halves.                                           |
| Embeddings in Redis (RediSearch)           | Redis is a cache here; anything in it must be reconstructible. Knowledge base entries are user data and belong in the durable store.                                                                  |
| Full-text search only (`tsvector`)         | Cheaper and no embedding vendor. Same recall problem as keyword search. Kept as the lexical half of the hybrid.                                                                                       |

### Revisit when

- Total vectors exceed ~1,000,000, **or** a single tenant exceeds ~50,000 entries.
- p95 `search_knowledge` latency exceeds 150 ms and HNSW tuning has been exhausted.
- A product requirement appears for cross-tenant or global semantic search — which would
  be a different product with a different threat model, and should be treated as one.
