# Nova Reception

**A multi-tenant AI phone receptionist for local businesses in India.**

Nova turns a business phone number into an always-available receptionist. It answers inbound calls, checks the business's live calendar before offering a time, books appointments safely, answers questions from the business's own data, captures leads, and transfers callers to a person when needed.

Each business has an isolated workspace, dedicated configuration, staff, services, knowledge base, phone numbers, call history, and dashboard. The agent never receives a tenant identifier from the caller or model; the server resolves it from the dialled number and scopes every operation before the call begins.

## What It Does

- **Answers and understands calls** through a persistent, bidirectional WebSocket media server built for long-lived phone conversations.
- **Books against real availability** across business hours, staff schedules, holidays, buffers, existing appointments, and temporary slot holds.
- **Prevents double bookings** with PostgreSQL exclusion constraints, not application-level check-then-insert logic.
- **Handles the full receptionist workflow:** availability, booking, rescheduling, cancellations, customer lookup, FAQs, lead capture, voicemail, and human transfer.
- **Keeps the conversation natural** with audio resampling, jitter buffering, pacing, interruption handling (barge-in), and per-turn latency tracking.
- **Fails safely** through a staged recovery path: retry, lead capture, speech-engine reconnect, human transfer, voicemail, then static fallback audio.
- **Protects tenant data** using PostgreSQL row-level security, tenant-scoped transactions, short-lived media JWTs, confirmation-gated write tools, and spend caps.

## Call Flow

```text
Caller
  -> Exotel / Twilio phone number
  -> Next.js answer endpoint resolves the business and creates a call
  -> Short-lived JWT authorizes the media WebSocket
  -> Fastify voice server streams audio to the speech engine
  -> Typed agent tools call tenant-scoped domain services
  -> PostgreSQL stores the booking, lead, transcript, and call outcome
  -> Dashboard exposes calls, appointments, customers, and configuration
```

## Repository Structure

```text
apps/
  web/          Next.js application: marketing site, authentication, dashboard, APIs
  voice/        Fastify media server: WebSockets, call sessions, audio pipeline
  worker/       Background-job service scaffold for summaries, retention, and rollups

packages/
  agent/        Typed tool catalogue, prompt construction, executor, and evaluation suite
  config/       Shared environment validation, TypeScript, and ESLint configuration
  core/         Framework-independent business logic for availability, holds, bookings, and calls
  db/           Prisma schema, PostgreSQL migrations, RLS, repositories, and seed data
  providers/    Telephony, speech, LLM, audio, billing, storage, and notification boundaries
  ui/           Shared React primitives, charts, styles, and design tokens

docs/           Architecture, database, voice, agent, compliance, and ADR documentation
scripts/        Local development and mock-environment tooling
```

## Core Technologies

- **Frontend and API:** Next.js 15, React 19, Auth.js
- **Voice runtime:** Fastify, `ws`, persistent WebSockets, OpenAI Realtime, Exotel/Twilio adapters
- **Data and jobs:** PostgreSQL 16, Prisma, pgvector, Redis, BullMQ
- **Validation and testing:** TypeScript, Zod, Vitest

## Engineering Principles

- A business fact is spoken only after a tool returns it.
- A caller must explicitly confirm any booking, reschedule, or cancellation.
- Tenant data is inaccessible without an explicit server-side scope.
- A booking is protected by the database even under concurrent callers.
- A failure should produce a graceful recovery path, never unexplained silence.
