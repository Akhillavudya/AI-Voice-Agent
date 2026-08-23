# DATABASE.md

Physical schema for Nova Reception. This is the specification Phase 1 implements as
`packages/db/prisma/schema.prisma` plus one raw SQL migration.

Read §4 (exclusion constraint) and §5 (slot holds) carefully. Everything else in this
document is bookkeeping; those two sections are the product.

---

## 0. Conventions

| Rule             | Value                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| Table names      | `snake_case`, plural                                                                            |
| Prisma models    | `PascalCase`, singular, `@@map`ped to the table                                                 |
| Primary keys     | `uuid` , `DEFAULT gen_random_uuid()` (pgcrypto, built in on PG 13+)                             |
| Timestamps       | `timestamptz`, always UTC. Rendered in `businesses.timezone`.                                   |
| Wall-clock times | `time` (no zone) — business hours are local wall clock, not instants                            |
| Money            | `integer` minor units (paise). Column suffix `_minor`. Never `float`, never `numeric` for money |
| Phone numbers    | `text`, E.164, normalised on write with `libphonenumber-js`                                     |
| Enums            | Postgres native enums. Adding a value is a migration; that is a feature                         |
| Soft delete      | `deleted_at timestamptz` on businesses, services, staff. Everything else hard-deletes           |
| Tenant key       | `business_id uuid` on every tenant-owned table, **leading** every composite index               |
| Audit            | `consent_events` and `audit_logs` are append-only. No UPDATE, no DELETE, ever                   |

### Required extensions

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- the exclusion constraint. §4
CREATE EXTENSION IF NOT EXISTS vector;      -- knowledge_entries.embedding. §3.19
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- customer/service name search
```

`btree_gist` is not optional. Without it you cannot put `staff_id WITH =` (a scalar
equality) in the same GiST exclusion constraint as a range overlap, because plain GiST
has no operator class for scalar equality on a `uuid`.

### Enum types

```sql
CREATE TYPE membership_role      AS ENUM ('owner','manager','staff','agency_admin');
CREATE TYPE business_status      AS ENUM ('onboarding','active','suspended','cancelled');
CREATE TYPE appointment_status   AS ENUM ('scheduled','confirmed','completed','cancelled','no_show');
CREATE TYPE appointment_source   AS ENUM ('ai_call','dashboard','web','import');
CREATE TYPE call_direction       AS ENUM ('inbound','outbound');
CREATE TYPE call_state           AS ENUM ('ringing','connecting','greeting','active',
                                          'tool_pending','failing','transferring',
                                          'transferred','voicemail','ended');
CREATE TYPE transcript_role      AS ENUM ('assistant','caller','system','tool');
CREATE TYPE tool_status          AS ENUM ('ok','error','rejected');
CREATE TYPE lead_status          AS ENUM ('new','contacted','qualified','converted','lost');
CREATE TYPE knowledge_kind       AS ENUM ('faq','policy','note');
CREATE TYPE agent_persona        AS ENUM ('friendly','professional','luxury','casual','concise');
CREATE TYPE phone_status         AS ENUM ('pending','active','releasing','released');
CREATE TYPE subscription_status  AS ENUM ('trialing','active','past_due','cancelled','paused');
CREATE TYPE usage_metric         AS ENUM ('minutes','calls','appointments','ai_tokens');
CREATE TYPE consent_type         AS ENUM ('ai_disclosure','recording','data_processing','marketing');
CREATE TYPE consent_method       AS ENUM ('voice_ivr','voice_verbal','web_form','dashboard','api','implied_inbound');
CREATE TYPE provider_kind        AS ENUM ('mock','exotel','twilio','plivo');
```

---

## 1. Entity map

```
agencies ──< businesses ──< memberships >── users
                │
                ├──< business_hours          ├──< phone_numbers
                ├──< holidays                ├──< subscriptions
                ├──< services ──< service_staff >── staff                    │
                │                                 ├──< staff_schedules       │
                │                                 └──< staff_time_off        │
                ├──< customers ──< appointments >──┴──────────────────────────┘
                │        │              │
                │        │              └──> calls (optional origin)
                │        └──< leads
                ├──< slot_holds  (staff_id, service_id, call_id)
                ├──< calls ──< transcript_segments
                │        └──< tool_invocations
                ├──< knowledge_entries
                ├──── ai_configs        (1:1)
                ├──── spend_guards      (1:1)
                ├──< usage_records
                ├──< consent_events     (append-only)
                └──< audit_logs         (append-only)
```

---

## 2. Identity and tenancy

### 2.1 `users`

| Column              | Type        | Null | Default             | Notes                                            |
| ------------------- | ----------- | ---- | ------------------- | ------------------------------------------------ |
| `id`                | uuid        | no   | `gen_random_uuid()` | PK                                               |
| `email`             | citext      | no   |                     | UNIQUE. `citext` so `A@x.com` = `a@x.com`        |
| `password_hash`     | text        | yes  |                     | NULL for OAuth-only accounts                     |
| `name`              | text        | yes  |                     |                                                  |
| `image`             | text        | yes  |                     |                                                  |
| `email_verified_at` | timestamptz | yes  |                     | login is refused until set for credentials users |
| `last_login_at`     | timestamptz | yes  |                     |                                                  |
| `created_at`        | timestamptz | no   | `now()`             |                                                  |
| `updated_at`        | timestamptz | no   | `now()`             |                                                  |

**Indexes** `users_pkey (id)`, `users_email_key UNIQUE (email)`

`users` is **not** tenant-scoped and has no RLS policy. It is reachable only through
`memberships`.

### 2.2 Auth.js v5 tables

Not in MASTER-PLAN 4.1 but required by the chosen auth strategy (DB sessions + Google
OAuth). Standard adapter shape, snake_cased.

**`accounts`** — `id`, `user_id → users.id ON DELETE CASCADE`, `type`, `provider`,
`provider_account_id`, `refresh_token`, `access_token`, `expires_at int`, `token_type`,
`scope`, `id_token`, `session_state`.
Indexes: UNIQUE `(provider, provider_account_id)`, `(user_id)`.

**`sessions`** — `id`, `session_token text UNIQUE`, `user_id → users.id ON DELETE
CASCADE`, `expires timestamptz`. Index `(user_id)`, `(expires)` for the sweeper.

**`verification_tokens`** — `identifier text`, `token text`, `expires timestamptz`,
PK `(identifier, token)`. Used for email verification and password reset.

### 2.3 `agencies`

Agency mode from day one (MASTER-PLAN 1.3): one login owns N businesses. One table and
one scope check now; a painful retrofit later.

| Column          | Type        | Null | Default             | Notes                                        |
| --------------- | ----------- | ---- | ------------------- | -------------------------------------------- |
| `id`            | uuid        | no   | `gen_random_uuid()` | PK                                           |
| `name`          | text        | no   |                     |                                              |
| `slug`          | text        | no   |                     | UNIQUE                                       |
| `owner_user_id` | uuid        | no   |                     | FK → `users.id` ON DELETE RESTRICT           |
| `branding`      | jsonb       | no   | `'{}'`              | logo url, accent colour, from-name for email |
| `created_at`    | timestamptz | no   | `now()`             |                                              |

**Indexes** `agencies_slug_key UNIQUE (slug)`, `(owner_user_id)`

### 2.4 `businesses`

| Column                      | Type             | Null | Default             | Notes                                                     |
| --------------------------- | ---------------- | ---- | ------------------- | --------------------------------------------------------- |
| `id`                        | uuid             | no   | `gen_random_uuid()` | PK                                                        |
| `agency_id`                 | uuid             | yes  |                     | FK → `agencies.id` ON DELETE SET NULL                     |
| `name`                      | text             | no   |                     |                                                           |
| `slug`                      | text             | no   |                     | UNIQUE. The `/app/[businessSlug]` segment                 |
| `industry`                  | text             | no   |                     | salon, dental, gym, physio, lab, coaching, realty, repair |
| `description`               | text             | yes  |                     |                                                           |
| `timezone`                  | text             | no   | `'Asia/Kolkata'`    | IANA. Every local-time computation uses this              |
| `address`                   | text             | yes  |                     |                                                           |
| `lat`                       | double precision | yes  |                     |                                                           |
| `lng`                       | double precision | yes  |                     |                                                           |
| `currency`                  | char(3)          | no   | `'INR'`             | ISO 4217                                                  |
| `locale`                    | text             | no   | `'en-IN'`           | default region for phone normalisation                    |
| `phone_public`              | text             | yes  |                     | E.164. What the AI reads out, not the AI's own number     |
| `website`                   | text             | yes  |                     |                                                           |
| `status`                    | business_status  | no   | `'onboarding'`      |                                                           |
| `recording_enabled`         | boolean          | no   | `false`             | **default OFF** — DPDP. See COMPLIANCE §3                 |
| `retention_transcript_days` | integer          | no   | `180`               | floor 30, enforced by CHECK                               |
| `retention_recording_days`  | integer          | no   | `90`                | floor 7, enforced by CHECK                                |
| `deleted_at`                | timestamptz      | yes  |                     | soft delete                                               |
| `created_at`                | timestamptz      | no   | `now()`             |                                                           |
| `updated_at`                | timestamptz      | no   | `now()`             |                                                           |

**Indexes** `businesses_slug_key UNIQUE (slug)`, `(agency_id)`,
`(status) WHERE deleted_at IS NULL`

**Checks** `retention_transcript_days >= 30`, `retention_recording_days >= 7`

### 2.5 `memberships`

| Column        | Type            | Null | Default             | Notes                                  |
| ------------- | --------------- | ---- | ------------------- | -------------------------------------- |
| `id`          | uuid            | no   | `gen_random_uuid()` | PK                                     |
| `user_id`     | uuid            | no   |                     | FK → `users.id` ON DELETE CASCADE      |
| `business_id` | uuid            | no   |                     | FK → `businesses.id` ON DELETE CASCADE |
| `role`        | membership_role | no   | `'staff'`           |                                        |
| `created_at`  | timestamptz     | no   | `now()`             |                                        |

**Indexes** `UNIQUE (user_id, business_id)`, `(business_id, role)`

The session carries the membership list. Middleware resolves `/app/:slug` against it
and returns **404** on a miss — never 403 (ARCHITECTURE §4.1).

---

## 3. Business configuration and operations

### 3.1 `business_hours`

| Column        | Type     | Null | Default             | Notes                                  |
| ------------- | -------- | ---- | ------------------- | -------------------------------------- |
| `id`          | uuid     | no   | `gen_random_uuid()` | PK                                     |
| `business_id` | uuid     | no   |                     | FK → `businesses.id` ON DELETE CASCADE |
| `weekday`     | smallint | no   |                     | 0 = Sunday … 6 = Saturday. CHECK 0..6  |
| `opens_at`    | time     | no   |                     | local wall clock                       |
| `closes_at`   | time     | no   |                     | CHECK `closes_at > opens_at`           |
| `is_closed`   | boolean  | no   | `false`             |                                        |

**Indexes** `UNIQUE (business_id, weekday, opens_at)` — the uniqueness includes
`opens_at` so a split shift (09:00–13:00, 16:00–20:00) is two rows, which is exactly
what a salon with a lunch break needs.

Overnight hours (22:00–02:00) are **two rows on two weekdays**, not one row where
`closes_at < opens_at`. The CHECK enforces that. This keeps the availability
arithmetic free of a wrap-around special case.

### 3.2 `holidays`

| Column        | Type    | Null | Default             | Notes                                     |
| ------------- | ------- | ---- | ------------------- | ----------------------------------------- |
| `id`          | uuid    | no   | `gen_random_uuid()` | PK                                        |
| `business_id` | uuid    | no   |                     | FK → `businesses.id` ON DELETE CASCADE    |
| `date`        | date    | no   |                     | local date in `businesses.timezone`       |
| `name`        | text    | no   |                     | "Diwali"                                  |
| `is_closed`   | boolean | no   | `true`              | `false` + `opens_at/closes_at` = half day |
| `opens_at`    | time    | yes  |                     | only when `is_closed = false`             |
| `closes_at`   | time    | yes  |                     |                                           |

**Indexes** `UNIQUE (business_id, date)`, `(business_id, date)`

### 3.3 `services`

| Column              | Type        | Null | Default             | Notes                                  |
| ------------------- | ----------- | ---- | ------------------- | -------------------------------------- |
| `id`                | uuid        | no   | `gen_random_uuid()` | PK                                     |
| `business_id`       | uuid        | no   |                     | FK → `businesses.id` ON DELETE CASCADE |
| `name`              | text        | no   |                     |                                        |
| `description`       | text        | yes  |                     |                                        |
| `price_minor`       | integer     | no   |                     | paise. CHECK `>= 0`                    |
| `currency`          | char(3)     | no   | `'INR'`             |                                        |
| `duration_min`      | integer     | no   |                     | CHECK `> 0 AND <= 480`                 |
| `buffer_before_min` | integer     | no   | `0`                 | CHECK `>= 0`                           |
| `buffer_after_min`  | integer     | no   | `0`                 | CHECK `>= 0`                           |
| `is_active`         | boolean     | no   | `true`              |                                        |
| `sort_order`        | integer     | no   | `0`                 |                                        |
| `deleted_at`        | timestamptz | yes  |                     |                                        |
| `created_at`        | timestamptz | no   | `now()`             |                                        |
| `updated_at`        | timestamptz | no   | `now()`             |                                        |

**Indexes** `(business_id, is_active, sort_order) WHERE deleted_at IS NULL`,
GIN trigram on `(name)` for search

### 3.4 `staff`

`id`, `business_id → businesses.id CASCADE`, `name`, `email citext?`, `phone?`,
`color text NOT NULL DEFAULT '#6366f1'`, `is_active bool DEFAULT true`, `deleted_at?`,
`created_at`, `updated_at`.

**Indexes** `(business_id, is_active) WHERE deleted_at IS NULL`

### 3.5 `service_staff`

Join table: who can perform what.

`service_id → services.id CASCADE`, `staff_id → staff.id CASCADE`,
PK `(service_id, staff_id)`. Extra index `(staff_id)` for the reverse lookup.

No `business_id` column: both parents carry it and both FKs cascade. This is the one
tenant-adjacent table without `business_id`, and it is safe because it is unreachable
except through a scoped parent. A trigger asserts `services.business_id =
staff.business_id` on insert.

### 3.6 `staff_schedules`

`id`, `staff_id → staff.id CASCADE`, `business_id` (denormalised for the composite
index and RLS), `weekday smallint CHECK 0..6`, `starts_at time`, `ends_at time
CHECK > starts_at`.

**Indexes** `UNIQUE (staff_id, weekday, starts_at)`, `(business_id, staff_id, weekday)`

A staff schedule **narrows** business hours; it never widens them. The availability
algorithm intersects the two.

### 3.7 `staff_time_off`

`id`, `staff_id → staff.id CASCADE`, `business_id`, `starts_at timestamptz`,
`ends_at timestamptz CHECK > starts_at`, `reason text?`, `created_at`.

**Indexes** `(business_id, staff_id, starts_at)`, and a GiST index on
`tstzrange(starts_at, ends_at)` so the availability query can use `&&`.

### 3.8 `customers`

| Column              | Type        | Null | Default             | Notes                                     |
| ------------------- | ----------- | ---- | ------------------- | ----------------------------------------- |
| `id`                | uuid        | no   | `gen_random_uuid()` | PK                                        |
| `business_id`       | uuid        | no   |                     | FK → `businesses.id` ON DELETE CASCADE    |
| `name`              | text        | yes  |                     |                                           |
| `phone`             | text        | no   |                     | E.164                                     |
| `email`             | citext      | yes  |                     |                                           |
| `notes`             | text        | yes  |                     |                                           |
| `tags`              | text[]      | no   | `'{}'`              |                                           |
| `consent_recording` | boolean     | no   | `false`             | mirror of the latest `consent_events` row |
| `consent_marketing` | boolean     | no   | `false`             | idem                                      |
| `erased_at`         | timestamptz | yes  |                     | DPDP erasure marker. COMPLIANCE §5        |
| `created_at`        | timestamptz | no   | `now()`             |                                           |
| `updated_at`        | timestamptz | no   | `now()`             |                                           |

**Indexes** `UNIQUE (business_id, phone)`, `(business_id, created_at DESC)`,
GIN trigram on `(name)`

The `consent_*` booleans are a **cache** of the append-only `consent_events` log for
cheap reads. `consent_events` is the record of truth; if they disagree, the log wins.

### 3.9 `appointments`

The centre of the product.

| Column                | Type               | Null | Default             | Notes                                  |
| --------------------- | ------------------ | ---- | ------------------- | -------------------------------------- |
| `id`                  | uuid               | no   | `gen_random_uuid()` | PK                                     |
| `business_id`         | uuid               | no   |                     | FK → `businesses.id` ON DELETE CASCADE |
| `customer_id`         | uuid               | no   |                     | FK → `customers.id` ON DELETE RESTRICT |
| `service_id`          | uuid               | no   |                     | FK → `services.id` ON DELETE RESTRICT  |
| `staff_id`            | uuid               | no   |                     | FK → `staff.id` ON DELETE RESTRICT     |
| `starts_at`           | timestamptz        | no   |                     | UTC                                    |
| `ends_at`             | timestamptz        | no   |                     | UTC. CHECK `> starts_at`               |
| `status`              | appointment_status | no   | `'scheduled'`       |                                        |
| `source`              | appointment_source | no   | `'ai_call'`         |                                        |
| `notes`               | text               | yes  |                     |                                        |
| `call_id`             | uuid               | yes  |                     | FK → `calls.id` ON DELETE SET NULL     |
| `cancelled_at`        | timestamptz        | yes  |                     |                                        |
| `cancellation_reason` | text               | yes  |                     |                                        |
| `active_range`        | tstzrange          | yes  | **GENERATED**       | §4. Never written by application code  |
| `created_at`          | timestamptz        | no   | `now()`             |                                        |
| `updated_at`          | timestamptz        | no   | `now()`             |                                        |

`ON DELETE RESTRICT` on service and staff is deliberate: services and staff soft-delete
(`deleted_at`), so an appointment can never be orphaned by a deletion. A hard delete
that would orphan a booking should fail loudly.

**Indexes**

```sql
CREATE INDEX appointments_tenant_time_idx ON appointments (business_id, starts_at);
CREATE INDEX appointments_staff_time_idx  ON appointments (business_id, staff_id, starts_at);
CREATE INDEX appointments_customer_idx    ON appointments (business_id, customer_id, starts_at DESC);
CREATE INDEX appointments_status_idx      ON appointments (business_id, status, starts_at)
       WHERE status IN ('scheduled','confirmed');
CREATE INDEX appointments_call_idx        ON appointments (call_id) WHERE call_id IS NOT NULL;
-- plus the GiST index that backs the exclusion constraint, created implicitly by it
```

Every index leads on `business_id`. A plan that scans by date and filters tenant
afterwards is a bug (MASTER-PLAN 4.2).

### 3.10 `slot_holds`

| Column        | Type        | Null | Default             | Notes                                                       |
| ------------- | ----------- | ---- | ------------------- | ----------------------------------------------------------- |
| `id`          | uuid        | no   | `gen_random_uuid()` | PK                                                          |
| `business_id` | uuid        | no   |                     | FK → `businesses.id` ON DELETE CASCADE                      |
| `staff_id`    | uuid        | no   |                     | FK → `staff.id` ON DELETE CASCADE                           |
| `service_id`  | uuid        | no   |                     | FK → `services.id` ON DELETE CASCADE                        |
| `call_id`     | uuid        | yes  |                     | FK → `calls.id` ON DELETE CASCADE. NULL for dashboard holds |
| `token`       | text        | no   |                     | UNIQUE. The opaque `hold_token` the model receives          |
| `starts_at`   | timestamptz | no   |                     |                                                             |
| `ends_at`     | timestamptz | no   |                     | CHECK `> starts_at`                                         |
| `expires_at`  | timestamptz | no   |                     | `now() + HOLD_TTL_SECONDS` (120 s)                          |
| `consumed_at` | timestamptz | yes  |                     | non-NULL = converted into an appointment                    |
| `live_range`  | tstzrange   | yes  | **GENERATED**       | §5                                                          |
| `created_at`  | timestamptz | no   | `now()`             |                                                             |

`token` is 128 bits of `crypto.randomBytes`, base64url. It is **not** the row id. The
model never receives a database identifier it could enumerate or forge; a hold token
is a bearer capability scoped to one call.

**Indexes**

```sql
CREATE UNIQUE INDEX slot_holds_token_key ON slot_holds (token);
CREATE INDEX slot_holds_call_idx  ON slot_holds (call_id) WHERE consumed_at IS NULL;
CREATE INDEX slot_holds_sweep_idx ON slot_holds (expires_at) WHERE consumed_at IS NULL;
CREATE INDEX slot_holds_staff_idx ON slot_holds (business_id, staff_id, starts_at);
```

`slot_holds` is the one table with **no soft delete and no retention value**. Rows are
garbage once expired or consumed; the sweeper hard-deletes them.

### 3.11 `calls`

| Column                   | Type           | Null | Default             | Notes                                                                                  |
| ------------------------ | -------------- | ---- | ------------------- | -------------------------------------------------------------------------------------- |
| `id`                     | uuid           | no   | `gen_random_uuid()` | PK                                                                                     |
| `business_id`            | uuid           | no   |                     | FK → `businesses.id` ON DELETE CASCADE                                                 |
| `provider`               | provider_kind  | no   |                     |                                                                                        |
| `provider_call_sid`      | text           | no   |                     | UNIQUE with `provider`                                                                 |
| `direction`              | call_direction | no   | `'inbound'`         | v1 is inbound only                                                                     |
| `from_number`            | text           | no   |                     | E.164                                                                                  |
| `to_number`              | text           | no   |                     | E.164                                                                                  |
| `customer_id`            | uuid           | yes  |                     | FK → `customers.id` ON DELETE SET NULL                                                 |
| `started_at`             | timestamptz    | no   | `now()`             | webhook received                                                                       |
| `answered_at`            | timestamptz    | yes  |                     | media socket opened                                                                    |
| `ended_at`               | timestamptz    | yes  |                     |                                                                                        |
| `last_activity_at`       | timestamptz    | yes  |                     | watchdog input. ARCHITECTURE §5 Phase F                                                |
| `duration_sec`           | integer        | yes  |                     | billed unit. Computed at finalisation                                                  |
| `state`                  | call_state     | no   | `'ringing'`         | ARCHITECTURE §6                                                                        |
| `end_reason`             | text           | yes  |                     | `caller_hangup`, `transferred`, `hard_cap`, `watchdog_timeout`, `spend_guard`, `error` |
| `primary_intent`         | text           | yes  |                     | set by the summary job                                                                 |
| `intents`                | text[]         | no   | `'{}'`              |                                                                                        |
| `summary`                | text           | yes  |                     |                                                                                        |
| `sentiment`              | text           | yes  |                     | `positive` / `neutral` / `negative`                                                    |
| `resolved_by_ai`         | boolean        | no   | `false`             |                                                                                        |
| `transferred`            | boolean        | no   | `false`             |                                                                                        |
| `recording_url`          | text           | yes  |                     | R2 key. NULL unless consent granted                                                    |
| `recording_consent`      | boolean        | no   | `false`             |                                                                                        |
| `recording_delete_after` | timestamptz    | yes  |                     | retention job input                                                                    |
| `cost_minor`             | integer        | no   | `0`                 | paise, all-in for this call                                                            |
| `tokens_in`              | integer        | no   | `0`                 |                                                                                        |
| `tokens_out`             | integer        | no   | `0`                 |                                                                                        |
| `created_at`             | timestamptz    | no   | `now()`             |                                                                                        |

**Indexes**

```sql
CREATE UNIQUE INDEX calls_provider_sid_key ON calls (provider, provider_call_sid);
CREATE INDEX calls_tenant_time_idx  ON calls (business_id, started_at DESC);
CREATE INDEX calls_customer_idx     ON calls (business_id, customer_id, started_at DESC);
CREATE INDEX calls_open_idx         ON calls (state, last_activity_at)
       WHERE state NOT IN ('ended','transferred','voicemail');   -- watchdog
CREATE INDEX calls_recording_gc_idx ON calls (recording_delete_after)
       WHERE recording_url IS NOT NULL;
```

`calls_open_idx` is a partial index over what is normally a handful of rows. The
watchdog runs every 30 seconds forever; it must not seq-scan a growing table.

### 3.12 `transcript_segments`

| Column            | Type            | Null | Default             | Notes                                             |
| ----------------- | --------------- | ---- | ------------------- | ------------------------------------------------- |
| `id`              | uuid            | no   | `gen_random_uuid()` | PK                                                |
| `call_id`         | uuid            | no   |                     | FK → `calls.id` ON DELETE CASCADE                 |
| `business_id`     | uuid            | no   |                     | denormalised for RLS and retention                |
| `seq`             | integer         | no   |                     | monotonic within the call                         |
| `role`            | transcript_role | no   |                     |                                                   |
| `text`            | text            | no   |                     |                                                   |
| `started_ms`      | integer         | no   |                     | ms from `answered_at`                             |
| `ended_ms`        | integer         | yes  |                     |                                                   |
| `turn_latency_ms` | integer         | yes  |                     | caller-stopped → first audio out. MASTER-PLAN 3.2 |
| `tool_name`       | text            | yes  |                     | set when `role = 'tool'`                          |
| `redacted_at`     | timestamptz     | yes  |                     | DPDP erasure blanks `text` and stamps this        |

**Indexes** `UNIQUE (call_id, seq)`, `(business_id, call_id, seq)`

Written in batches every 3 seconds during the call, not per delta. A crash loses at
most three seconds of transcript.

### 3.13 `tool_invocations`

| Column            | Type        | Null | Default             | Notes                                                     |
| ----------------- | ----------- | ---- | ------------------- | --------------------------------------------------------- |
| `id`              | uuid        | no   | `gen_random_uuid()` | PK                                                        |
| `call_id`         | uuid        | no   |                     | FK → `calls.id` ON DELETE CASCADE                         |
| `business_id`     | uuid        | no   |                     |                                                           |
| `turn_seq`        | integer     | no   |                     |                                                           |
| `name`            | text        | no   |                     | tool name                                                 |
| `args`            | jsonb       | no   |                     | as validated, after `business_id` injection               |
| `result`          | jsonb       | yes  |                     | the `ToolResult` returned to the model                    |
| `status`          | tool_status | no   |                     | `rejected` = never executed (rate limit, missing confirm) |
| `error_code`      | text        | yes  |                     | the `code` from a `{ ok:false }` result                   |
| `duration_ms`     | integer     | no   |                     |                                                           |
| `idempotency_key` | text        | no   |                     | **UNIQUE**. `hash(call_id, turn_seq, name, args)`         |
| `created_at`      | timestamptz | no   | `now()`             |                                                           |

**Indexes** `UNIQUE (idempotency_key)`, `(call_id, turn_seq)`,
`(business_id, name, created_at DESC)`

The unique index is the enforcement mechanism, not a nicety: a model that retries
`book_appointment` after a timeout hits a unique violation and the executor returns the
cached first result instead of booking twice.

A row is written for **every attempt**, including rejections. The call-detail screen's
tool chips read straight from this table.

### 3.14 `leads`

`id`, `business_id → businesses.id CASCADE`, `call_id? → calls.id SET NULL`,
`customer_id? → customers.id SET NULL`, `name`, `phone`, `email citext?`, `interest text`,
`preferred_time text?`, `source text NOT NULL DEFAULT 'ai_call'`,
`status lead_status NOT NULL DEFAULT 'new'`, `notes?`, `value_minor int?`,
`erased_at?`, `created_at`, `updated_at`.

**Indexes** `(business_id, status, created_at DESC)`, `(business_id, phone)`

### 3.15 `knowledge_entries`

| Column        | Type           | Null | Default             | Notes                                                         |
| ------------- | -------------- | ---- | ------------------- | ------------------------------------------------------------- |
| `id`          | uuid           | no   | `gen_random_uuid()` | PK                                                            |
| `business_id` | uuid           | no   |                     | FK → `businesses.id` ON DELETE CASCADE                        |
| `kind`        | knowledge_kind | no   | `'faq'`             |                                                               |
| `question`    | text           | yes  |                     | required when `kind = 'faq'`                                  |
| `answer`      | text           | no   |                     |                                                               |
| `embedding`   | `vector(1536)` | yes  |                     | `EMBEDDING_DIMENSIONS`. Changing it is a migration + re-embed |
| `is_active`   | boolean        | no   | `true`              |                                                               |
| `created_at`  | timestamptz    | no   | `now()`             |                                                               |
| `updated_at`  | timestamptz    | no   | `now()`             |                                                               |

**Indexes**

```sql
CREATE INDEX knowledge_tenant_idx ON knowledge_entries (business_id, is_active);
CREATE INDEX knowledge_embedding_idx ON knowledge_entries
  USING hnsw (embedding vector_cosine_ops);
```

At v1 volumes (tens of entries per tenant) the HNSW index barely earns its keep and a
sequential scan inside one tenant is fine. Create it anyway — it costs nothing now and
avoids a migration when a tenant uploads 500 policy paragraphs. See ADR-005.

### 3.16 `ai_configs`

One row per business. The system prompt is assembled from this, never hand-written
into code (MASTER-PLAN 5.6).

| Column                 | Type          | Null | Default             | Notes                                                   |
| ---------------------- | ------------- | ---- | ------------------- | ------------------------------------------------------- |
| `id`                   | uuid          | no   | `gen_random_uuid()` | PK                                                      |
| `business_id`          | uuid          | no   |                     | **UNIQUE**. FK → `businesses.id` ON DELETE CASCADE      |
| `agent_name`           | text          | no   | `'Nova'`            |                                                         |
| `greeting_template`    | text          | no   |                     | **CHECK: must contain an AI disclosure.** COMPLIANCE §2 |
| `persona`              | agent_persona | no   | `'friendly'`        |                                                         |
| `voice_id`             | text          | no   | `'marin'`           | engine-specific                                         |
| `language`             | text          | no   | `'en-IN'`           | v1: `en-IN` or `hi-IN` code-mixed                       |
| `speaking_rate`        | numeric(3,2)  | no   | `1.00`              | CHECK 0.5..2.0                                          |
| `max_response_words`   | integer       | no   | `45`                | CHECK 10..200                                           |
| `allow_booking`        | boolean       | no   | `true`              |                                                         |
| `allow_cancel`         | boolean       | no   | `true`              |                                                         |
| `allow_reschedule`     | boolean       | no   | `true`              |                                                         |
| `escalation_number`    | text          | yes  |                     | E.164                                                   |
| `escalation_hours`     | jsonb         | no   | `'{}'`              | when a human is reachable                               |
| `voicemail_message`    | text          | no   |                     |                                                         |
| `custom_instructions`  | text          | yes  |                     | CHECK `length <= 2000`                                  |
| `slot_granularity_min` | integer       | no   | `15`                | CHECK in (5,10,15,20,30,60)                             |
| `min_notice_minutes`   | integer       | no   | `60`                | CHECK `>= 0`                                            |
| `max_advance_days`     | integer       | no   | `60`                | CHECK 1..365                                            |
| `updated_at`           | timestamptz   | no   | `now()`             |                                                         |

The last three exist because MASTER-PLAN 5.3 references them as defaults but 4.1 does
not list them. They belong here: they are per-tenant availability policy.

`custom_instructions` is length-capped because it is free text a customer controls and
it lands in the system prompt. Prompt-injection defence is in AGENT.md §3.

### 3.17 `phone_numbers`

`id`, `business_id → businesses.id CASCADE`, `provider provider_kind`,
`e164 text NOT NULL UNIQUE`, `provider_ref text?`, `status phone_status DEFAULT 'pending'`,
`verified_at?`, `created_at`.

**Indexes** `UNIQUE (e164)`, `(business_id, status)`

`UNIQUE (e164)` globally, not per tenant. Two businesses cannot share an inbound number
— the answer webhook resolves `To` → `business_id` and must be unambiguous.

### 3.18 `subscriptions`

`id`, `business_id → businesses.id CASCADE`, `plan text` (`starter|growth|pro`),
`status subscription_status`, `provider_ref text?`, `current_period_start timestamptz`,
`current_period_end timestamptz`, `included_minutes int`, `minute_overage_minor int`,
`cancel_at timestamptz?`, `created_at`, `updated_at`.

**Indexes** `(business_id, status)`, partial UNIQUE
`(business_id) WHERE status IN ('trialing','active','past_due')` — one live
subscription per business, enforced by the database.

### 3.19 `usage_records`

`id`, `business_id`, `period_start date`, `metric usage_metric`, `value numeric(14,2)`.

**Indexes** `UNIQUE (business_id, period_start, metric)`,
`(business_id, metric, period_start DESC)`

`numeric` here, not integer: `minutes` is fractional and `ai_tokens` is large. This is
a _metering_ column, not money.

Rolled up by `apps/worker`. Idempotent: the job upserts on the unique key, so
re-running a day's rollup is safe.

### 3.20 `spend_guards`

`business_id uuid PRIMARY KEY → businesses.id CASCADE`,
`daily_minute_cap int NOT NULL`, `daily_cost_cap_minor int NOT NULL`,
`is_tripped bool NOT NULL DEFAULT false`, `tripped_at timestamptz?`,
`auto_reset bool NOT NULL DEFAULT true`, `updated_at`.

Checked **before answering any call**. A tripped guard means the AI is never connected:
the answer webhook returns a transfer-or-voicemail instruction instead of a socket URL.
Defaults come from `DEFAULT_DAILY_MINUTE_CAP` / `DEFAULT_DAILY_COST_CAP_MINOR`.

### 3.21 `consent_events` — append-only

| Column             | Type           | Null | Default             | Notes                                                 |
| ------------------ | -------------- | ---- | ------------------- | ----------------------------------------------------- |
| `id`               | uuid           | no   | `gen_random_uuid()` | PK                                                    |
| `business_id`      | uuid           | no   |                     | FK → `businesses.id` ON DELETE RESTRICT               |
| `call_id`          | uuid           | yes  |                     | FK → `calls.id` **ON DELETE SET NULL**                |
| `customer_id`      | uuid           | yes  |                     | FK → `customers.id` **ON DELETE SET NULL**            |
| `phone`            | text           | no   |                     | E.164. Survives customer erasure — see below          |
| `type`             | consent_type   | no   |                     |                                                       |
| `granted`          | boolean        | yes  |                     | NULL = asked, not yet answered                        |
| `method`           | consent_method | no   |                     |                                                       |
| `notice_text_hash` | char(64)       | no   |                     | SHA-256 hex of the exact notice spoken. COMPLIANCE §4 |
| `notice_version`   | text           | no   |                     | e.g. `greeting/v3` — human-readable pointer           |
| `occurred_at`      | timestamptz    | no   | `now()`             |                                                       |

**Indexes** `(business_id, phone, type, occurred_at DESC)`,
`(business_id, occurred_at DESC)`, `(call_id)`

`ON DELETE RESTRICT` against `businesses` and `SET NULL` (never `CASCADE`) against
`calls`/`customers` is the whole point: deleting a call or erasing a customer must not
destroy the record that consent was obtained. **Erasing the consent log destroys your
own defence.**

Append-only is enforced, not just documented:

```sql
CREATE RULE consent_events_no_update AS ON UPDATE TO consent_events DO INSTEAD NOTHING;
CREATE RULE consent_events_no_delete AS ON DELETE TO consent_events DO INSTEAD NOTHING;
REVOKE UPDATE, DELETE ON consent_events FROM PUBLIC;
```

A consent _withdrawal_ is a new row with `granted = false`, never an edit.

### 3.22 `audit_logs` — append-only

`id`, `business_id?`, `actor_user_id? → users.id SET NULL`, `action text`,
`entity text`, `entity_id uuid?`, `before jsonb?`, `after jsonb?`, `ip inet?`,
`ua text?`, `created_at timestamptz DEFAULT now()`.

**Indexes** `(business_id, created_at DESC)`, `(entity, entity_id)`,
`(actor_user_id, created_at DESC)`

Same append-only rules. `actor_user_id` is NULL when the actor is the AI; the
`entity`/`entity_id` plus the linked `call_id` in `before`/`after` identify it.

---

## 4. The exclusion constraint — how double-booking is actually prevented

### 4.1 The problem

Application-level "check then insert" is a race:

```
  T1: SELECT … no conflict for 15:30              T2: SELECT … no conflict for 15:30
  T1: INSERT appointment 15:30                    T2: INSERT appointment 15:30
                         ↑ both succeed. Two customers, one chair, one hour.
```

`SERIALIZABLE` would catch it, at the cost of serialisation failures across the whole
application. Advisory locks would work but require every writer to remember to take
one. A constraint cannot be forgotten.

### 4.2 The SQL

```sql
-- 1. Enable the extension. Required so a uuid equality operator and a range overlap
--    operator can live in the same GiST index. Plain GiST has no opclass for `uuid =`.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 2. A generated column that is the appointment's occupied interval — but ONLY while
--    the appointment actually occupies the calendar.
ALTER TABLE appointments
  ADD COLUMN active_range tstzrange
  GENERATED ALWAYS AS (
    CASE WHEN status IN ('scheduled','confirmed')
         THEN tstzrange(starts_at, ends_at, '[)')
         ELSE NULL
    END
  ) STORED;

-- 3. The constraint. Two rows conflict when they are the same staff member AND their
--    ranges overlap.
ALTER TABLE appointments
  ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (staff_id WITH =, active_range WITH &&);
```

### 4.3 Why each piece is the way it is

**`GENERATED ALWAYS … STORED`.** The range is derived, never written. Application code
cannot set `starts_at` and `active_range` inconsistently, because it cannot set
`active_range` at all. Prisma will not manage this column; Phase 1 marks it
`@ignore` in the schema and creates it in raw SQL.

**The `CASE` producing `NULL`.** In a GiST exclusion constraint, **rows where the
indexed expression is NULL are not considered**. So a `cancelled` or `no_show`
appointment has `active_range = NULL`, is invisible to the constraint, and its slot is
free the instant the status changes. No trigger, no cleanup job, no "deleted" flag
juggling. Changing status to `cancelled` frees the slot in the same UPDATE.

**`'[)'` bounds — inclusive start, exclusive end.** A 15:00–16:00 appointment and a
16:00–17:00 appointment do **not** overlap. With the default `'[]'` they would, and
back-to-back bookings — the normal case for a salon — would be impossible.

**`staff_id WITH =`.** Scoped per staff member, which is the real resource. Note that
`business_id` is deliberately _absent_: `staff_id` is globally unique and belongs to
exactly one business, so adding `business_id WITH =` would be redundant and would make
the index wider for no benefit.

**Buffers are not in the range.** `buffer_before_min` / `buffer_after_min` are
availability _policy_ (the algorithm in MASTER-PLAN 5.3 applies them when generating
candidates), not calendar occupancy. Baking buffers into `active_range` would mean a
manual dashboard booking that legitimately ignores a buffer becomes impossible, and it
would make the stored range disagree with the times shown to the customer.

### 4.4 What the application must do about it

```
On INSERT/UPDATE conflict Postgres raises SQLSTATE 23P01 (exclusion_violation).
```

Every write path catches exactly that code and maps it to:

```ts
{ ok: false, code: 'SLOT_TAKEN', message: 'That time was just booked.', retryable: false }
```

`retryable: false` is deliberate. Retrying the same slot will fail identically. The
agent's instruction is: apologise briefly, call `check_availability` again, offer new
times (AGENT.md §5).

**Required test** (CLAUDE.md): two concurrent transactions insert overlapping
appointments for one staff member; exactly one commits, the other raises `23P01`. Plus:
cancelling an appointment frees its slot immediately, in the same transaction.

### 4.5 The identical pattern on `slot_holds`

A hold must block other holds as well as other bookings — otherwise
`check_availability` running twice in two concurrent calls offers 15:30 to both callers
and one of them is guaranteed disappointment.

```sql
ALTER TABLE slot_holds
  ADD COLUMN live_range tstzrange
  GENERATED ALWAYS AS (
    CASE WHEN consumed_at IS NULL
         THEN tstzrange(starts_at, ends_at, '[)')
         ELSE NULL
    END
  ) STORED;

ALTER TABLE slot_holds
  ADD CONSTRAINT slot_holds_no_overlap
  EXCLUDE USING gist (staff_id WITH =, live_range WITH &&)
  WHERE (consumed_at IS NULL);
```

The predicate and the `CASE` overlap on purpose: the `WHERE` clause keeps the index
small (it only ever contains live holds), and the `CASE` makes consumption free the
slot even before the sweeper runs.

**`expires_at` is not in the constraint, and cannot be.** A constraint predicate must
be `IMMUTABLE`; `now()` is not. An expired-but-unswept hold therefore still blocks. The
mitigations are, in order of importance:

1. Holds are released **immediately** when the call ends (ARCHITECTURE §5 E3).
2. Non-chosen holds are deleted the moment one is consumed.
3. A sweeper runs every 60 s.
4. The availability query filters `expires_at > now()` explicitly, so an expired hold
   never suppresses a slot in the answer even if the row still exists.

So the constraint is a _safety net against concurrent holds_, and the query is what
users actually experience. Worst case, a hold lingers ~60 s past expiry and blocks a
concurrent hold on the same slot — but not a booking, because `book_appointment` checks
the appointment constraint, not the hold constraint.

---

## 5. The slot-hold pattern

> The AI offered a 3:30 PM slot. The caller said "yes" 18 seconds later.
> In those 18 seconds, someone else booked 3:30. What happens?

Nothing bad — because 3:30 was never free during those 18 seconds.

### 5.1 The sequence

```
┌─ check_availability ────────────────────────────────────────────── t+0.00s ─┐
│  core computes candidates (< 50 ms)                                          │
│  ONE transaction:                                                            │
│     INSERT slot_holds ×3   expires_at = now() + 120s                         │
│                            call_id    = <this call>                          │
│                            token      = base64url(randomBytes(16))           │
│                            consumed_at = NULL                                │
│  returns [{ hold_token, starts_at, ends_at, staff_id, staff_name }] ×3        │
└──────────────────────────────────────────────────────────────────────────────┘
     │
     │  "I have 3:30, 4:15 or 5:00 — which works?"            t+2s
     │  caller thinks, talks, spells their name…              t+2s … t+20s
     │  "3:30."                                               t+20s
     │  agent reads back the details, caller says yes          t+26s
     ▼
┌─ book_appointment { hold_token, …, confirmed_by_caller: true } ─── t+27s ────┐
│  ONE transaction:                                                            │
│    a. SELECT * FROM slot_holds WHERE token = $1 FOR UPDATE                   │
│         not found            → HOLD_INVALID                                  │
│         consumed_at NOT NULL → HOLD_CONSUMED                                 │
│         expires_at < now()   → HOLD_EXPIRED                                  │
│         call_id <> this call → HOLD_INVALID  (never leak that it exists)      │
│    b. INSERT … ON CONFLICT (business_id, phone) DO UPDATE  -- customers       │
│    c. INSERT INTO appointments (…)      ← the exclusion constraint decides    │
│    d. UPDATE slot_holds SET consumed_at = now() WHERE id = <this hold>        │
│       DELETE FROM slot_holds WHERE call_id = <this call> AND consumed_at IS NULL │
│    e. INSERT INTO audit_logs (…)                                             │
│  COMMIT                                                                      │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 5.2 Why a hold and not an optimistic insert

Without holds, the AI reads out three times computed from a snapshot that is stale the
moment it is spoken. The caller picks one; a 30 % chance of "sorry, that just went" on
a busy salon is a terrible product. Holds make the offered times _actually reserved_
for the length of a human decision.

Without an expiry, a caller who hangs up mid-sentence blocks the calendar forever.
120 s is the tuned number: long enough for a person to decide and spell a phone number,
short enough that an abandoned call costs almost nothing.

### 5.3 The five ways a hold ends

| Ending           | Mechanism                                                           | Latency   |
| ---------------- | ------------------------------------------------------------------- | --------- |
| Consumed         | `book_appointment` sets `consumed_at`                               | immediate |
| Sibling consumed | same transaction deletes the call's other holds                     | immediate |
| Call ended       | teardown deletes all `call_id = X AND consumed_at IS NULL`          | immediate |
| Expired          | sweeper `DELETE … WHERE consumed_at IS NULL AND expires_at < now()` | ≤ 60 s    |
| Business deleted | `ON DELETE CASCADE`                                                 | immediate |

The sweeper is the **last** line, not the first. If it is the only thing releasing
holds, a busy tenant carries a rolling 60-second shadow of phantom unavailability.

```sql
-- apps/worker, every 60 s
DELETE FROM slot_holds
 WHERE consumed_at IS NULL
   AND expires_at < now() - interval '5 seconds';
```

The 5-second grace avoids racing a `book_appointment` that is mid-transaction against a
hold expiring at that instant. The `FOR UPDATE` in step (a) would serialise them anyway,
but losing the row underneath an in-flight booking turns a clean `HOLD_EXPIRED` into a
confusing `HOLD_INVALID`.

### 5.4 The hold token

```ts
token = base64url(crypto.randomBytes(16)) // 128 bits
```

Not the row `id`. Not a JWT. The model receives it, repeats it back in
`book_appointment`, and can do nothing else with it. It is unguessable, single-use,
bound to one `call_id`, and expires. If a hold token leaked into a transcript that
later reached another tenant, it would still be useless: consumption checks `call_id`.

This is the same reasoning as `business_id` never being a tool parameter (CLAUDE.md #2)
— **the model is untrusted input**, and the only identifiers it holds are opaque,
scoped, and expiring.

### 5.5 Error codes the hold path can return

| Code            | Cause                                     | Agent behaviour                                      |
| --------------- | ----------------------------------------- | ---------------------------------------------------- |
| `HOLD_INVALID`  | unknown token, or belongs to another call | re-run `check_availability`                          |
| `HOLD_EXPIRED`  | `expires_at < now()`                      | "let me re-check those times" → `check_availability` |
| `HOLD_CONSUMED` | already booked (model retry)              | idempotency usually catches this first               |
| `SLOT_TAKEN`    | `23P01` from the appointment insert       | apologise, `check_availability`, offer new times     |

`SLOT_TAKEN` after a valid hold should be rare — the hold constraint prevents concurrent
_holds_, so the usual cause is a dashboard booking made by a human while the call was in
progress. It must still be handled; it is not impossible, it is just uncommon.

---

## 6. Tenant isolation

Two layers, because one is always the one that gets forgotten.

### 6.1 Layer 1 — Row Level Security

Applied to every tenant-owned table.

```sql
ALTER TABLE appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointments FORCE ROW LEVEL SECURITY;   -- applies to the table owner too

CREATE POLICY tenant_isolation ON appointments
  USING      (business_id = current_setting('app.business_id', true)::uuid)
  WITH CHECK (business_id = current_setting('app.business_id', true)::uuid);
```

`FORCE` matters: without it, the role that owns the table (which is usually the role the
application connects as) bypasses RLS entirely and the policy is decorative.

`WITH CHECK` matters: `USING` alone filters reads. Without `WITH CHECK`, a tenant can
_insert_ a row belonging to someone else.

`current_setting('app.business_id', true)` — the `true` means "return NULL if unset"
rather than erroring. An unset setting yields NULL, `business_id = NULL` is NULL, and
the row is filtered out. **Unscoped queries return nothing, not everything.** That is
the correct failure direction.

Tables with RLS: `businesses` (via `id`), `memberships`, `business_hours`, `holidays`,
`services`, `staff`, `staff_schedules`, `staff_time_off`, `customers`, `appointments`,
`slot_holds`, `calls`, `transcript_segments`, `tool_invocations`, `leads`,
`knowledge_entries`, `ai_configs`, `phone_numbers`, `subscriptions`, `usage_records`,
`spend_guards`, `consent_events`, `audit_logs`.

Tables without: `users`, `accounts`, `sessions`, `verification_tokens`, `agencies`,
`service_staff` (reachable only through scoped parents).

Migrations run as a separate role with `BYPASSRLS`. The application role never has it.

### 6.2 Layer 2 — `withTenant`

```ts
export async function withTenant<T>(businessId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.business_id', ${businessId}, true)`
    return fn(tx)
  })
}
```

Two details Phase 1 must get right:

- **`set_config(..., true)`, not `SET LOCAL` via string interpolation.** `SET LOCAL`
  cannot be parameterised, so using it means interpolating the id into the SQL string —
  an injection shape, even though `businessId` is internal today. `set_config` takes
  the value as a bind parameter. The third argument `true` means transaction-local,
  which is what `SET LOCAL` gives you and is essential with a connection pool —
  otherwise the setting leaks to the next request that borrows the connection.
- **It must be a transaction.** Outside one, "transaction-local" means nothing.

A Prisma client extension wraps every query on a tenant table and throws
`TenantScopeError` if `app.business_id` is unset. Belt and braces: RLS makes the query
return nothing, the extension makes it _loud_ instead of silently empty, which is the
difference between a caught bug and an empty dashboard nobody can explain.

### 6.3 The required test

```
business A's session reads business B's appointment by direct id  →  NOT FOUND
```

Not forbidden. `403` confirms the row exists. See ARCHITECTURE §4.1.

---

## 7. Retention and erasure at the schema level

Details and policy in `docs/COMPLIANCE.md`. What the schema must support:

| Data                              | Default                                      | Mechanism                                       |
| --------------------------------- | -------------------------------------------- | ----------------------------------------------- |
| `transcript_segments.text`        | `businesses.retention_transcript_days` (180) | nightly job blanks `text`, stamps `redacted_at` |
| `calls.recording_url` + R2 object | `retention_recording_days` (90)              | nightly job by `recording_delete_after`         |
| `slot_holds`                      | 120 s                                        | sweeper, hard delete                            |
| `sessions`                        | on expiry                                    | sweeper, hard delete                            |
| `audit_logs`                      | `RETENTION_AUDIT_LOG_DAYS` (7 y)             | nightly job                                     |
| `consent_events`                  | **never**                                    | no deletion path exists                         |
| `usage_records`                   | **never**                                    | aggregates carry no PII                         |

Erasure by phone number nulls PII in `customers`, `leads`, and `transcript_segments`,
stamps `erased_at`, and leaves `consent_events` and `usage_records` untouched. That is
why `consent_events.phone` is a plain column and not only a FK: after the customer row
is erased, the consent record must still be findable by the number that gave it.

---

## 8. Deviations from MASTER-PLAN 4.1, and why

Everything here is an addition or a tightening. Nothing listed in MASTER-PLAN was
dropped.

| Change                                                                                        | Reason                                                                                |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Added `accounts`, `sessions`, `verification_tokens`                                           | required by Auth.js v5 with DB sessions (MASTER-PLAN 2.1); not listed in 4.1          |
| Added `calls.last_activity_at`                                                                | the watchdog in MASTER-PLAN 3.3 needs an input; there was none                        |
| Added `calls.recording_delete_after`                                                          | retention job needs an indexed deadline, not a computed one                           |
| Added `slot_holds.token` distinct from `id`                                                   | the model must never hold a database identifier (MASTER-PLAN 5.5 rule 2, generalised) |
| Added `ai_configs.slot_granularity_min`, `min_notice_minutes`, `max_advance_days`             | referenced by the algorithm in 5.3, absent from 4.1                                   |
| Added `businesses.recording_enabled`, `retention_transcript_days`, `retention_recording_days` | MASTER-PLAN 8.4 requires per-business retention; no columns existed                   |
| Added `holidays.opens_at/closes_at`                                                           | 8.x and 9.1 both require half-day handling; `is_closed` alone cannot express it       |
| Added `customers.erased_at`, `leads.erased_at`, `transcript_segments.redacted_at`             | erasure must be auditable and idempotent                                              |
| Added `consent_events.notice_version`                                                         | the hash proves _which_ text; the version makes the log readable by a human           |
| Split `business_hours` uniqueness to include `opens_at`                                       | split shifts (lunch break) are the common case in this market                         |
| `service_staff` has no `business_id`                                                          | both parents carry it; a trigger asserts they match                                   |
| `withTenant` uses `set_config` bind parameter                                                 | MASTER-PLAN 4.4's `$executeRawUnsafe` string interpolation is an injection shape      |
| `usage_records.value` is `numeric(14,2)`                                                      | fractional minutes and large token counts                                             |
