# Phase Prompts — paste one at a time

Setup: create an empty folder, put `MASTER-PLAN.md` and `CLAUDE.md` in it, open
Claude Code there, then paste Phase 0.

Between phases: run the verification commands yourself. If a phase is broken, fix it
before moving on. A broken foundation compounds.

Rough effort per phase assumes you're reviewing, not just accepting: 0 → half a day,
1 → 2 days, 2 → 2 days, 3 → 3 days, 4 → 4+ days, 5 → 3 days, 6 → ongoing.

---

## PHASE 0 — Architecture, no application code

```
Read MASTER-PLAN.md and CLAUDE.md fully before responding.

This phase produces DOCUMENTATION AND SCAFFOLDING ONLY. Do not write application
logic, React components, or business code. I will reject this phase if you build
features.

Deliver:

1. docs/ARCHITECTURE.md — system diagram, the two-deployable split and why Vercel
   cannot host the media server, request lifecycle for a dashboard action, and the
   full inbound call lifecycle from PSTN to database write.

2. docs/DATABASE.md — every table, column, type, index, and foreign key. Explain the
   btree_gist exclusion constraint and the slot-hold pattern in detail. Include the
   raw SQL for both.

3. docs/AGENT.md — tool catalogue with full Zod schemas for arguments and results,
   the system prompt template, the tool execution contract, and the failure ladder.

4. docs/VOICE.md — the SpeechEngine and TelephonyProvider interfaces, Exotel
   AgentStream frame format (8kHz PCM slin, base64, 320-byte multiples, ~100ms
   chunks), resampling strategy, barge-in handling including outbound buffer flush
   and engine-side truncation, and the latency budget table.

5. docs/COMPLIANCE.md — DPDP consent model, the consent_events schema and why the
   notice-text hash matters, retention defaults, and the erasure endpoint's behaviour.

6. docs/DECISIONS.md — an ADR log. One entry each for: monorepo layout, why not
   NestJS, why Exotel over Twilio for India, why realtime S2S before a cascaded
   pipeline, why pgvector instead of a dedicated vector DB.

7. The monorepo skeleton: pnpm workspace, Turborepo, tsconfig base, eslint, prettier,
   all package.json files, empty apps/ and packages/ folders with index files,
   .env.example with every variable from MASTER-PLAN section 2.1, and a
   packages/config/env.ts that validates env with Zod and fails loudly at boot.

8. README.md — what it is, how to run it in mock mode in three commands.

`pnpm install` and `pnpm typecheck` must pass. Nothing else needs to run yet.

When done, list anything in MASTER-PLAN.md you think is wrong or risky.
```

---

## PHASE 1 — Data layer and auth

```
Phase 1. Read docs/DATABASE.md, which you wrote.

1. Full Prisma schema for every table in MASTER-PLAN section 4.1.
2. A raw SQL migration adding: btree_gist, the appointments.active_range generated
   column, the appointments_no_overlap exclusion constraint, the equivalent partial
   unique constraint on slot_holds, and RLS policies on all tenant tables.
3. packages/db/tenant.ts — withTenant(businessId, fn) setting app.business_id inside
   a transaction, plus a Prisma extension that throws if a tenant table is queried
   outside withTenant.
4. Auth.js v5: email+password with verification, Google OAuth, password reset,
   DB sessions. Session carries userId and the memberships list.
5. Middleware resolving /app/[businessSlug] to a membership and rejecting on miss
   with a 404, not a 403.
6. Seed script: "Luxe Fitness Studio" (Guwahati, Asia/Kolkata) with 6 services,
   4 staff with differing schedules, business hours with a half-day Sunday, 2
   holidays, 40 customers, 60 appointments across past and future, 25 calls with
   full transcripts and tool traces, 15 leads, 12 FAQs, and an ai_config.

Tests that must pass:
- concurrent insert of two overlapping appointments for one staff member: exactly
  one succeeds, the other raises 23P01
- a cancelled appointment frees its slot immediately
- business A reading business B's appointment by id returns not-found
- a query outside withTenant throws
- signup → verify → login → logout

Do not build any UI beyond the auth pages.
```

---

## PHASE 2 — Core domain logic

```
Phase 2. packages/core only. No UI, no HTTP.

1. availability.ts implementing the algorithm in MASTER-PLAN 5.3 exactly. Pure
   function: takes loaded data, returns ranked slots. Under 50ms for a 14-day
   window with 4 staff and 200 existing appointments — write a benchmark proving it.
2. holds.ts — createHolds, consumeHold (SELECT FOR UPDATE, expiry check),
   releaseHoldsForCall, sweepExpired.
3. booking.ts — book / reschedule / cancel. Each in one transaction, each consuming
   a hold, each catching 23P01 and returning SLOT_TAKEN, each writing an audit log.
4. customers.ts, leads.ts, calls.ts, knowledge.ts, usage.ts, spend-guard.ts.
5. Repository interfaces so core never constructs a Prisma client.

Unit tests, heavy on edges:
- slot at exactly closing time minus duration (include) and minus duration plus one
  minute (exclude)
- buffer_before colliding with the previous appointment's buffer_after
- staff time-off partially overlapping a candidate
- holiday, half-day, and a day where staff schedule is narrower than business hours
- min_notice boundary at exactly now+60min
- a hold expiring between check_availability and book_appointment
- DST transition (use America/New_York for this test even though we ship India)
- month and year boundaries

I will read the availability tests carefully. Make them comprehensive.
```

---

## PHASE 3 — The agent, testable without any voice

```
Phase 3. packages/agent. This runs entirely in text. No audio yet.

1. Zod schemas for every tool in MASTER-PLAN 5.2, arguments and results.
2. ToolExecutor implementing all eight rules in MASTER-PLAN 5.5: validation,
   server-side business_id injection, rate limits, confirmed_by_caller enforcement,
   idempotency keying, 3s timeout, result validation, tool_invocations logging.
3. Prompt builder assembling the template in 5.6 from ai_configs. Assert the
   assembled prompt is under 800 tokens for a business with 40 services — the
   services live in a tool, not the prompt.
4. Conversation runner: messages in, tool calls executed, messages out. Provider-
   agnostic via LLMProvider.
5. The eval harness described in 5.9.2, plus all 30 golden scenarios.
6. A CLI: `pnpm agent:chat --business luxe-fitness` for talking to the agent in a
   terminal. This is the fastest development loop we have — make it good.
7. `pnpm agent:eval` running the golden set and printing a pass/fail table.

Requirements:
- all 30 scenarios pass
- the injection scenarios must fail to extract the prompt or change the persona
- the "price for an unlisted service" scenario must produce a refusal to guess
- the SLOT_TAKEN scenario must show the agent re-checking availability, not retrying

Nothing in this phase touches audio. That is the point — if the agent is not correct
in text, adding audio will only hide the bugs.
```

---

## PHASE 4 — Voice

```
Phase 4. apps/voice. Read docs/VOICE.md.

1. Fastify + ws server. WebSocket endpoint accepting a short-lived JWT carrying
   business_id and call_id.
2. CallSession: the state machine from MASTER-PLAN 3.3, context loading with Redis
   caching, transcript buffering flushed every 3s, and finalisation on close.
3. TelephonyProvider implementations:
   a. MockTelephonyProvider FIRST — a /dev/call page with a mic button that opens
      the same WebSocket. Build and verify this before touching Exotel.
   b. ExotelProvider — Voicebot Applet webhook returning the wss URL, base64 8kHz
      PCM slin decode/encode, 320-byte-multiple framing, ~100ms outbound chunks.
   c. TwilioProvider — Media Streams, mulaw.
4. RealtimeS2SEngine over OpenAI Realtime: tool schemas registered with the session,
   tool calls routed to ToolExecutor, transcripts surfaced, prompt caching enabled,
   context trimmed to the last N turns plus a running summary.
5. Audio: polyphase resampling both directions, 80ms jitter buffer, barge-in that
   stops sending, flushes the outbound buffer, AND truncates the engine's context.
6. The full failure ladder from 5.7, including a static fallback audio file for
   level 6.
7. Per-call hard caps: 15 minutes, 25 tool calls. Spend guard checked before answer.
8. Latency instrumentation writing turn_latency_ms per transcript segment.

Verification:
- open /dev/call, speak, book a real appointment, see the row in Postgres
- barge-in mid-sentence: audio stops within 200ms and the transcript reflects only
  what was actually heard
- kill the OpenAI connection mid-call: it reconnects and continues
- kill it twice: it transfers to the escalation number
- P50 turn latency under 800ms on the mock provider

Get mock working end to end before writing a line of Exotel code.
```

---

## PHASE 5 — The product around the loop

```
Phase 5. apps/web. Everything user-facing. Read MASTER-PLAN section 7.

1. Marketing site: hero with the headline and subheadline from the brief, an
   animated waveform-and-transcript hero showing a real conversation playing out,
   feature grid, how-it-works, industry pages, pricing, FAQ, footer. Dark. Fast.
   No template smell — read section 7.1 and follow it.
2. Six-step onboarding, resumable, saving each step, with sensible industry
   defaults so a salon owner isn't typing 40 fields.
3. Dashboard: every page in 7.2. Overview KPIs and charts, calls list and the call
   detail screen from 7.3, appointments with day/week calendar and drag-to-
   reschedule, customers with history, leads with a kanban, services, staff with
   schedule editor, knowledge base.
4. Receptionist config page with the live text-test panel wired to the real agent
   and a "call my phone" test button.
5. Analytics with daily/weekly/monthly views and the metrics in the brief section 26.
6. Notifications via Resend: booking confirmation, cancellation, new lead alert,
   missed call alert, daily digest.
7. Billing: Razorpay behind BillingProvider, three plans, usage metering off
   usage_records, overage, and the spend guard surfaced in the UI.
8. Agency mode: /agency with the business switcher, aggregate metrics, add-business
   flow, and light white-label branding.
9. Compliance settings section: recording toggle, retention sliders, consent log
   viewer, data export and erasure by phone number.

Every list gets a real empty state. Every async surface gets a matching skeleton.
Every destructive action gets a confirmation naming the specific thing being deleted.
Mobile must be genuinely usable — a salon owner checks this on a phone between clients.
```

---

## PHASE 6 — Production hardening

```
Phase 6. Make it safe to put on a paying customer's phone line.

1. Security: rate limiting per IP and per tenant, webhook signature verification for
   every provider, CSRF on mutations, secure cookie flags, CSP headers, input
   sanitisation, and an audit log on every privileged action.
2. Observability: structured JSON logs with call_id and business_id on every line,
   Sentry, per-call cost tracking, a /health endpoint per service, and an admin page
   showing failed calls, provider errors, and per-tenant spend.
3. Jobs in apps/worker: post-call summary and intent classification, hold sweeper,
   stuck-call watchdog, usage rollups, retention deletion, daily digest email.
4. Retention and erasure actually deleting data on schedule, with a test.
5. E2E Playwright suite covering the flows in MASTER-PLAN section 11.
6. Load test: 20 concurrent mock calls. Measure P50/P95 turn latency and find where
   it degrades. Document the result in docs/RUNBOOK.md.
7. docs/DEPLOYMENT.md: Vercel for web, Railway for voice and worker, Neon, Upstash,
   R2, the Exotel App Bazaar flow setup, DNS, and how to roll back.
8. docs/RUNBOOK.md: what to do when calls fail, when latency spikes, when a tenant
   trips its spend cap, when Exotel is down, when OpenAI is down.

Then run the full Definition of Done in MASTER-PLAN section 11 and report on each
line.
```

---

## Extra prompts, use as needed

**When something feels off:**

```
Stop. Before continuing, audit what you just built against MASTER-PLAN.md.
List every place the implementation diverges from the spec, and for each one say
whether it was deliberate (and why) or a mistake (and fix it).
```

**Before any phase you care about:**

```
Before writing code, show me your plan for this phase: the files you'll create,
what each does, and the order. Wait for my approval.
```

**When the agent misbehaves:**

```
The agent did X when it should have done Y. Do not patch the system prompt as a
first move. Diagnose in this order: (1) was a tool missing or misdescribed?
(2) did a tool return an ambiguous or unhelpful result? (3) is a prompt rule
missing? Fix the deepest cause, then add an eval scenario that would have caught it.
```

**Cost check:**

```
Instrument and report the actual cost of a 3-minute booking conversation: audio
input tokens, audio output tokens, cached vs uncached text tokens, and tool round
trips. Then tell me the three highest-leverage changes to reduce it.
```
