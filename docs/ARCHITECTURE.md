# ARCHITECTURE.md

System architecture for Nova Reception. Derived from `MASTER-PLAN.md` sections 2 and 3.
Where this document and `MASTER-PLAN.md` disagree, MASTER-PLAN wins — tell someone.

---

## 1. The shape of the system

One product, two deployables, one database.

```
                              PSTN  (a customer's phone)
                                │
                                │  dials +91 XXXXX XXXXX
                                ▼
                    ┌───────────────────────────┐
                    │  Exotel                   │
                    │  App Bazaar flow          │
                    │  → Voicebot Applet        │
                    └───────────┬───────────────┘
                        (1) HTTPS│         (2) WebSocket
                    webhook, once│         bidirectional, 2–10 min
                                │                     │
                                ▼                     ▼
        ┌──────────────────────────────┐   ┌──────────────────────────────┐
        │  apps/web                    │   │  apps/voice                  │
        │  Next.js 15 App Router       │   │  Fastify + ws                │
        │  Vercel (serverless)         │   │  Railway (persistent proc.)  │
        │                              │   │                              │
        │  · marketing site            │   │  · CallSession state machine │
        │  · dashboard (RSC + actions) │   │  · TelephonyProvider codecs  │
        │  · REST API + webhooks       │   │  · SpeechEngine (Realtime)   │
        │  · answer-webhook: mints JWT │   │  · ToolExecutor → core       │
        │  · Auth.js v5, DB sessions   │   │  · transcript buffer         │
        └──────────────┬───────────────┘   └───────────────┬──────────────┘
                       │                                   │
                       │   both import packages/core       │
                       │   directly. No HTTP between them  │
                       │   on the call path.               │
                       ▼                                   ▼
        ┌────────────────────────────────────────────────────────────────┐
        │  packages/core   pure domain logic, interfaces injected        │
        │  packages/agent  tool schemas, executor, prompt builder        │
        │  packages/db     Prisma + withTenant()                         │
        │  packages/providers  telephony · speech · llm · notify ·       │
        │                      billing · storage  (iface + impl + mock)  │
        └──────────────┬─────────────────────────────┬───────────────────┘
                       │                             │
                       ▼                             ▼
            ┌────────────────────┐        ┌────────────────────┐
            │  PostgreSQL 16     │        │  Redis             │
            │  Neon              │        │  Upstash           │
            │  · RLS per tenant  │        │  · context cache   │
            │  · btree_gist      │        │  · rate limits     │
            │  · pgvector        │        │  · BullMQ          │
            └────────────────────┘        └─────────┬──────────┘
                                                    │
                                          ┌─────────▼──────────┐
                                          │  apps/worker       │
                                          │  BullMQ consumers  │
                                          │  Railway           │
                                          └────────────────────┘
```

Third deployable — `apps/worker` — exists but is not on the call path. It consumes the
same Redis, imports the same `packages/core`, and can be co-located with `apps/voice`
on the same host without changing anything.

---

## 2. Why there are two deployables, and why that is not negotiable

### 2.1 The physical facts of a phone call

| Property                 | Value                                                                      |
| ------------------------ | -------------------------------------------------------------------------- |
| Connection               | one WebSocket, bidirectional, opened by the telephony provider             |
| Duration                 | 2–10 minutes typical, 15 minutes hard cap                                  |
| Inbound rate             | 8 kHz mono PCM16 → 16,000 bytes/sec → 50 frames/sec at 20 ms               |
| Outbound rate            | same, in ~100 ms chunks                                                    |
| Frames per 6-minute call | ~36,000 in, ~36,000 out                                                    |
| Tolerable added latency  | tens of milliseconds, on a total budget of 800 ms                          |
| State held per call      | engine session, jitter buffer, transcript buffer, hold tokens, turn timers |

### 2.2 Why Vercel cannot host that

Vercel functions are a **request/response** execution model. Each of these is
independently fatal:

1. **No inbound WebSocket server.** A Vercel Function does not listen on a socket; it
   is invoked with a request and returns a response. There is no API for accepting a
   WebSocket upgrade from a third party and holding it. This alone ends the discussion.
2. **Execution-duration caps.** Functions are bounded (tens of seconds to a few
   minutes depending on plan and runtime). A 10-minute call outlives the function.
3. **No durable in-process state.** Any invocation may land on a different instance.
   A media session is nothing but in-process state: the engine socket, the jitter
   buffer, the barge-in bookkeeping. Externalising that to Redis per 20 ms frame is
   an absurd amount of I/O and blows the latency budget by itself.
4. **Cold starts.** A cold start in the middle of the greeting is a caller hearing
   silence. The failure ladder exists to prevent silence, not to paper over the
   platform.
5. **Cost model.** GB-seconds billing for a process that is mostly idle waiting on a
   socket is the worst possible fit. A persistent container that multiplexes hundreds
   of concurrent calls is an order of magnitude cheaper.

**Edge runtime does not rescue this.** Edge functions can act as a WebSocket _client_
in some configurations, but they still cannot be the _server_ the telephony provider
dials into, still have execution limits, and add a network hop to Postgres. Do not
attempt it. Do not put the media server in a Next.js route handler.

### 2.3 What each deployable is allowed to do

|                              | apps/web (Vercel)     | apps/voice (Railway) | apps/worker (Railway) |
| ---------------------------- | --------------------- | -------------------- | --------------------- |
| Serve HTML / RSC             | yes                   | no                   | no                    |
| Own the user session         | yes                   | no                   | no                    |
| Answer the telephony webhook | **yes**               | no                   | no                    |
| Mint the media-socket JWT    | **yes**               | no                   | no                    |
| Hold the media WebSocket     | no                    | **yes**              | no                    |
| Talk to the speech engine    | no                    | **yes**              | no                    |
| Execute agent tools          | yes (test panel only) | **yes**              | no                    |
| Write appointments           | yes (dashboard)       | **yes** (agent)      | no                    |
| Run cron / queued jobs       | no                    | no                   | **yes**               |
| Scale to zero                | yes                   | **never**            | yes                   |

### 2.4 The no-HTTP-on-the-call-path rule

`apps/voice` **imports `packages/core` directly**. It does not call `apps/web`'s REST
API for business logic.

Reason: the latency budget in §5 allows 200–400 ms for the model's first token. A
tool call that goes `voice → HTTPS → Vercel → cold start? → Postgres → back` costs
80–400 ms before the query even runs, and `check_availability` sits on the critical
path of the booking conversation. In-process, the same call is a Postgres round trip
of a few milliseconds.

The corollary: **`packages/core` must stay framework-free** (CLAUDE.md #4). The moment
core imports Next.js, it cannot be imported by a Fastify process, and the only way out
is the HTTP hop we just rejected.

Both deployables therefore need `DATABASE_URL`. Both are trusted. Anything untrusted
(the caller, the browser) reaches the database only through the boundaries in §4 and §6.

---

## 3. Package dependency rules

```
apps/web ─────┐
apps/voice ───┼──► packages/agent ──► packages/core ──► (interfaces only)
apps/worker ──┘                            │
      │                                    ▼
      └──────────────────────────────► packages/db ──► PostgreSQL
      │
      └──────────────────────────────► packages/providers (concrete impls)
```

Allowed:

- `apps/*` → anything.
- `packages/agent` → `packages/core`, provider **interfaces**.
- `packages/core` → provider **interfaces** only. No Prisma client construction; it
  receives repositories. No React, no Next, no Fastify.
- `packages/providers` → external SDKs, `packages/config`.
- `packages/db` → Prisma, `packages/config`.

Forbidden, and worth a lint rule when someone breaks it:

- `packages/core` → `apps/*`
- `packages/core` → a concrete provider (`@nova/providers/telephony/exotel`)
- `packages/core` → `next`, `react`, `fastify`
- `packages/db` → `packages/core` (dependency points the other way)

Composition — deciding that `TELEPHONY_PROVIDER=exotel` means "construct
`ExotelProvider`" — happens in `apps/*`, once, at boot. Core never chooses.

This is what makes `PROVIDER_MODE=mock` real rather than a flag with `if` statements
scattered through the domain logic, and it is what makes the eval harness able to run
the _actual_ tool layer against a seeded database with no network at all.

---

## 4. Request lifecycle: a dashboard action

Concrete example: an owner drags an appointment to a new time on the calendar.

```
 1. Browser                POST (server action) /app/luxe-fitness/appointments
                           payload: { appointmentId, newStartsAt }
                           Next.js server-action encryption + CSRF token

 2. Vercel · middleware    reads the Auth.js session cookie
                           unauthenticated  → 302 /login
                           resolves :businessSlug → business
                             no membership  → 404  (NOT 403 — see below)
                           attaches { userId, businessId, role } to the request

 3. Server action          "use server"
                           a. Zod-parses the payload. Invalid → { error: { code:
                              'VALIDATION', message } }. No throw reaches the client.
                           b. re-reads the session server-side. The client-supplied
                              businessId is never trusted; it comes from the resolved
                              membership.
                           c. role check: staff may not reschedule others' bookings.

 4. packages/core          rescheduleAppointment(businessId, { ... })
                           businessId is the FIRST argument. Always. (CLAUDE.md #2)

 5. packages/db            withTenant(businessId, async (tx) => { ... })
                             SET LOCAL app.business_id = '<uuid>'
                           opens ONE transaction. Everything below is inside it.

 6. PostgreSQL             RLS policy filters every row by
                             business_id = current_setting('app.business_id')::uuid
                           · SELECT ... FOR UPDATE the slot hold (if any)
                           · UPDATE appointments SET starts_at, ends_at
                           · the exclusion constraint appointments_no_overlap is the
                             final arbiter. Overlap → 23P01, transaction aborts.
                           · INSERT audit_logs (before, after, actor, ip, ua)

 7. Result                 23P01           → { error: { code: 'SLOT_TAKEN', ... } }
                           P0001 / no rows → { error: { code: 'NOT_FOUND', ... } }
                           ok              → { data: appointment }

 8. Cache + UI             revalidateTag(`b:${businessId}:appointments`)
                           DEL redis  ctx:business:<id>   (hours/staff may be stale)
                           RSC re-renders; optimistic UI reconciles or rolls back

 9. Side effects           enqueue BullMQ: notify.appointment_rescheduled
                           (email is NEVER sent inside the transaction — a slow SMTP
                            call must not hold a row lock)
```

### 4.1 Why 404 and not 403

A `403 Forbidden` on `/app/rival-salon/appointments/9f2c…` tells the requester that
`rival-salon` exists and that appointment `9f2c…` exists. That is a data leak by
status code. Every cross-tenant miss — wrong slug, wrong membership, right slug but
an ID belonging to another business — returns **404** with an identical body.

There is an integration test for this and it is not optional (CLAUDE.md, testing
expectations).

### 4.2 Where validation happens

Zod runs at **every** boundary, not once:

| Boundary                            | Schema                                           |
| ----------------------------------- | ------------------------------------------------ |
| Server action / route handler input | request schema                                   |
| Tool arguments from the model       | tool arg schema                                  |
| Tool results back to the model      | tool result schema                               |
| Provider webhook payload            | webhook schema, **after** signature verification |
| `process.env`                       | `packages/config/src/env.ts`                     |

A validated boundary is the only place a `code` string is minted. Downstream code
receives typed values and never re-parses strings.

---

## 5. Inbound call lifecycle: PSTN to database write

This is the loop the entire product exists to serve. Numbers in `[ ]` are the latency
budget for that step.

### Phase A — Answer (HTTP, once, before any audio)

```
A1  Caller dials +91 XXXXX XXXXX.
A2  Exotel matches the number to an App Bazaar flow whose Voicebot Applet is
    configured with your webhook URL.
A3  Exotel → apps/web:
        GET /api/webhooks/voice/exotel?From=%2B9198…&To=%2B9180…&CallSid=abc123
A4  apps/web, in order, and it fails closed at every step:
      a. verifyWebhook(req)         provider signature / shared secret. Bad → 403.
      b. parseIncomingCall(req)     → { from, to, providerCallSid }  (Zod-validated)
      c. resolve `to` → phone_numbers → business_id.  Miss → polite "not in service".
      d. subscription check         status must be active|trialing.
      e. spend_guards check         is_tripped, or today's minutes/cost over cap
                                    → return a transfer-or-voicemail instruction and
                                      STOP. The AI is never connected. (MASTER-PLAN 6.4)
      f. INSERT calls (state='ringing', direction='inbound', from, to,
                       provider_call_sid, started_at=now())
      g. INSERT consent_events (type='ai_disclosure', granted=null, phone,
                       notice_text_hash=<hash of the greeting template>)
      h. mint JWT  { businessId, callId, providerCallSid }  signed with
                   VOICE_JWT_SECRET, exp = now + VOICE_JWT_TTL_SECONDS (60 s)
      i. respond with the provider-specific answer instruction:
            { url: "wss://voice.novareception.in/call?token=<JWT>" }
```

The JWT is short-lived and single-purpose. It is _not_ a user session. It carries no
privileges beyond "this socket may act as this call for this business", and
`apps/voice` re-derives everything else from the database. The caller never sees it;
it goes provider-to-provider.

### Phase B — Connect (WebSocket opens)

```
B1  Exotel opens  wss://voice…/call?token=…                                 [40–80 ms]
B2  apps/voice verifies the JWT. Invalid/expired → close 4401, no audio, log.
B3  Exotel sends the AgentStream `start` frame carrying stream_sid, call_sid,
    and the caller's From/To. Cross-check against the JWT claims; mismatch → close.
B4  Load BusinessContext:
        Redis  GET ctx:business:<id>                        (60 s TTL)   [~2 ms hit]
        miss → ONE Postgres read of business + ai_config + hours + escalation
               + service count, then SETEX.                              [~15 ms]
B5  Build the system prompt (docs/AGENT.md §3) — under 800 tokens, no service list.
B6  Boot the SpeechEngine with the prompt and the tool schemas.
B7  UPDATE calls SET state='connecting', answered_at=now()
B8  state → 'greeting'. The engine speaks the disclosure greeting.
        "Thanks for calling Luxe Fitness — you're speaking with our AI assistant…"
    The greeting template is validated at save time to contain a disclosure; a
    business cannot configure this away. (docs/COMPLIANCE.md §2)
B9  UPDATE consent_events SET granted=true for the ai_disclosure row once the
    greeting has actually been emitted — the log records what was *said*, not what
    was planned.
B10 state → 'active'.
```

### Phase C — The turn loop

```
   inbound audio ──► TelephonyProvider.decodeInboundFrame()   base64 → PCM16 8 kHz
                 ──► resample 8 k → 24 k (polyphase)                        [<2 ms]
                 ──► engine.pushAudio()

   engine detects end of speech (server VAD)                          [200–400 ms]
   engine emits text/audio deltas                                     [200–400 ms]

   outbound audio ◄── engine.onAudioOut()  PCM16 24 kHz
                  ◄── resample 24 k → 8 k
                  ◄── jitter buffer (80 ms), frame to 320-byte multiples
                  ◄── TelephonyProvider.encodeOutboundFrame() → base64
                  ◄── ws.send in ~100 ms chunks                         [40–80 ms]

   barge-in: caller speaks while we are speaking
       1. stop sending frames immediately
       2. FLUSH the outbound buffer — the provider has queued audio we already sent
       3. engine.interrupt() so the model truncates its own context to what the
          caller actually heard
     (docs/VOICE.md §5. Skipping step 3 is the classic "AI references something it
      never finished saying" bug.)
```

### Phase D — A tool call becomes a database write

The booking case, end to end. This is the part that must be correct.

```
D1  engine emits: check_availability { service_id, date: "2026-08-24",
                                       part_of_day: "afternoon" }

D2  ToolExecutor (docs/AGENT.md §4):
      · Zod-parse the args. Invalid → structured error, never a throw.
      · INJECT business_id server-side. The model cannot supply it; it is not a
        field in any tool schema. (CLAUDE.md #2)
      · rate limits: ≤25 tool calls/call, ≤6 consecutive same tool.
      · idempotency key = hash(call_id, turn_seq, tool_name, args); replay → cached.
      · 3000 ms timeout.
      · a filler is spoken at 800 ms so the caller never hears dead air.

D3  packages/core  checkAvailability(businessId, { … })                  [<50 ms]
      Redis-cached hours/schedules, ONE appointments query, ONE holds query,
      candidate generation in the business timezone, ranked, TOP 3 ONLY.

D4  Inside the same transaction: INSERT 3 slot_holds
      (expires_at = now() + 120 s, call_id = <this call>, consumed_at = NULL)
    Returns opaque hold_tokens. The model never sees a staff UUID or an internal id.

D5  Result validated against the tool's result schema, then handed to the engine.
    INSERT tool_invocations (name, args, result, status, duration_ms, idempotency_key)

D6  Agent says: "I have 3:30, 4:15, or 5:00 — which works?"

D7  Caller: "3:30."     ← 18 seconds pass. Someone else may book 3:30 in that gap.

D8  Agent reads back the details and requires a yes, then emits:
      book_appointment { hold_token, customer_name, customer_phone,
                         confirmed_by_caller: true }
    ToolExecutor rejects the call outright if confirmed_by_caller is not true.

D9  packages/core  bookAppointment(businessId, …) — ONE transaction:
      a. SELECT … FROM slot_holds WHERE id=… FOR UPDATE
         consumed_at IS NOT NULL     → HOLD_CONSUMED
         expires_at < now()          → HOLD_EXPIRED
      b. upsert customers  (UNIQUE (business_id, phone))
      c. INSERT appointments …
         ── the exclusion constraint appointments_no_overlap decides. Not the
            application. Not a prior SELECT. The database. (docs/DATABASE.md §4)
      d. UPDATE slot_holds SET consumed_at = now()  for this hold;
         DELETE the call's other holds — the caller took one, free the rest now.
      e. INSERT audit_logs
      f. commit

D10 23P01 (exclusion_violation) → { ok:false, code:'SLOT_TAKEN',
                                    message:'That time was just booked.',
                                    retryable:false }
    The agent's instruction for SLOT_TAKEN: apologise briefly, call
    check_availability again, offer new times. NEVER retry the same slot.

D11 Success → { ok:true, data:{ appointment_id, starts_at, staff_name, service_name } }
    Agent confirms out loud. It may not say "booked" before this result arrives.

D12 Enqueue: notify.booking_confirmation (email). Outside the transaction.
```

### Phase E — Teardown

```
E1  Socket closes (caller hangs up, provider ends, 15-minute cap, or transfer).
E2  Flush the transcript buffer (it is flushed every 3 s during the call too, so a
    crash loses at most 3 seconds of transcript).
E3  DELETE this call's unconsumed slot_holds. Immediately. A caller who hung up
    mid-booking must not block the calendar for the remaining hold TTL.
E4  UPDATE calls SET state='ended', ended_at, duration_sec, end_reason,
                     cost_minor, tokens_in, tokens_out
E5  Enqueue jobs:
      · call.summarize        LLM summary + intent classification + sentiment
      · usage.rollup          minutes and cost into usage_records
      · knowledge.embed       only if the call produced a new FAQ candidate
E6  If recording consent was granted: upload to R2, store recording_url, schedule
    deletion at RETENTION_RECORDING_DAYS.
```

### Phase F — The watchdog

A call row must never sit in a non-terminal state forever; if it does, every
analytics number derived from `duration_sec` is wrong and the minute billing is
wrong. `apps/worker` runs a watchdog every 30 s:

```
UPDATE calls
   SET state = 'ended', end_reason = 'watchdog_timeout', ended_at = now()
 WHERE state NOT IN ('ended','transferred','voicemail')
   AND coalesce(last_activity_at, started_at) < now() - interval '90 seconds';
```

---

## 6. Call state machine

Persisted on `calls.state`. Nothing implicit.

```
        ringing
           │  answer webhook returned a socket URL
           ▼
       connecting
           │  JWT verified, context loaded, engine booted
           ▼
        greeting
           │  disclosure spoken
           ▼
    ┌──► active ──────────┬─────────────────┬──────────────┐
    │      │              │                 │              │
    │      ▼              ▼                 ▼              ▼
    └── tool_pending  transferring      voicemail        ended
                          │                 │
                          ▼                 ▼
                     transferred          ended
                          │
                          ▼
                        ended

  any state ──(3 consecutive errors)──► failing ──► transferring | voicemail
  any state ──(MAX_CALL_SECONDS)─────► ended (end_reason='hard_cap')
  any state ──(90 s no activity)─────► ended (end_reason='watchdog_timeout')
```

Terminal states: `ended`, `transferred`, `voicemail`. Everything else is transient and
watched.

---

## 7. Caching

Redis holds only things that are cheap to rebuild. Postgres is the source of truth for
everything.

| Key                         | Contents                                     | TTL                | Invalidated by                   |
| --------------------------- | -------------------------------------------- | ------------------ | -------------------------------- |
| `ctx:business:<id>`         | business + ai_config + escalation + timezone | 60 s               | settings save, receptionist save |
| `ctx:hours:<id>`            | business_hours + holidays for ±30 days       | 60 s               | hours/holiday save               |
| `ctx:sched:<staffId>`       | staff_schedules + time_off                   | 60 s               | staff save                       |
| `rl:tool:<callId>`          | per-call tool counters                       | call lifetime      | —                                |
| `rl:ip:<ip>`                | HTTP rate limit                              | 60 s               | —                                |
| `spend:<businessId>:<date>` | today's minutes and cost                     | until midnight IST | rollup job                       |
| `bull:*`                    | BullMQ queues                                | —                  | —                                |

Never cached: appointments, slot_holds, customers. A 60-second-stale availability
answer is a double booking waiting to happen; the exclusion constraint would catch it,
but the caller would hear "sorry, that just got taken" for a slot that was never free.

In development with no `REDIS_URL`, the cache falls back to an in-process Map with the
same interface. Production refuses to boot without Redis (`packages/config/src/env.ts`).

---

## 8. Failure and degradation

Full ladder in `docs/AGENT.md` §5. Architectural points:

- **Never silence.** Every degradation level has a spoken script. Dead air is the one
  thing a caller cannot interpret.
- **Level 6 fallback audio is a static file**, served from disk by `apps/voice`. If
  TTS is what broke, generating the apology with TTS also breaks.
- **The database is the last line, not the first.** Application checks are for good
  error messages; the exclusion constraint is for correctness.
- **Fail closed on money and identity, fail open on convenience.** A spend-guard trip
  refuses the AI and transfers. A Redis outage falls back to Postgres and keeps going.

---

## 9. Deployment topology

| Component      | Host          | Scaling                            | Notes                                   |
| -------------- | ------------- | ---------------------------------- | --------------------------------------- |
| `apps/web`     | Vercel        | serverless, scale to zero          | ISR for marketing, RSC for dashboard    |
| `apps/voice`   | Railway       | 1..N containers, **never** to zero | sticky per call by nature of the socket |
| `apps/worker`  | Railway       | 1..N containers                    | idempotent jobs, safe to run several    |
| PostgreSQL 16  | Neon          | pooled + direct URLs               | `btree_gist`, `pgvector` extensions     |
| Redis          | Upstash       | —                                  | cache, rate limits, BullMQ              |
| Object storage | Cloudflare R2 | —                                  | recordings, DPDP exports                |

`apps/voice` scaling note: a container can hold many concurrent calls — the work per
call is I/O-bound, not CPU-bound, apart from resampling. Load testing in Phase 6 finds
the real per-container ceiling; do not guess it.

---

## 10. What this architecture deliberately does not have

| Absent                                 | Why                                                                                                       |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| A separate API service (NestJS et al.) | `docs/DECISIONS.md` ADR-002                                                                               |
| A message bus between web and voice    | They share a database and a package. A bus would add latency and a failure mode for no gain at this size. |
| A dedicated vector database            | ADR-005                                                                                                   |
| gRPC / internal service mesh           | Two services.                                                                                             |
| Multi-region Postgres                  | India-only v1. Data residency arguments will bring this back; note it, do not build it.                   |
| Outbound calling                       | TRAI DLT is a different compliance surface entirely (MASTER-PLAN 1.4).                                    |
