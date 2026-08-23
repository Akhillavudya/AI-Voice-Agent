-- Nova Reception — the parts of the schema Prisma cannot express.
--
-- Order matters and each section is here for a reason:
--   1. CHECK constraints          domain rules the application must not be able to skip
--   2. Partial / expression idx   the ones with a WHERE clause or a non-btree method
--   3. Generated columns          appointments.active_range, slot_holds.live_range
--   4. Exclusion constraints      how double-booking is *actually* prevented
--   5. service_staff trigger      the one tenant-adjacent table without business_id
--   6. Append-only enforcement    consent_events, audit_logs
--   7. Row Level Security         every tenant-owned table
--
-- Reference: docs/DATABASE.md §4 (exclusion constraint), §5 (slot holds), §6 (tenancy).

-- ===========================================================================
-- 1. CHECK constraints
-- ===========================================================================

-- Retention floors a customer cannot configure below (MASTER-PLAN §4.1).
ALTER TABLE "businesses"
  ADD CONSTRAINT "businesses_retention_transcript_floor"
    CHECK ("retention_transcript_days" >= 30),
  ADD CONSTRAINT "businesses_retention_recording_floor"
    CHECK ("retention_recording_days" >= 7);

-- Overnight hours are two rows on two weekdays, never one wrapping row. This CHECK
-- is what keeps the availability arithmetic free of a wrap-around special case.
ALTER TABLE "business_hours"
  ADD CONSTRAINT "business_hours_weekday_range" CHECK ("weekday" BETWEEN 0 AND 6),
  ADD CONSTRAINT "business_hours_closes_after_opens" CHECK ("closes_at" > "opens_at");

-- A holiday is either a full closure (no times) or a half day (both times, ordered).
-- Nothing in between; `is_closed` alone cannot express a half day.
ALTER TABLE "holidays"
  ADD CONSTRAINT "holidays_half_day_shape" CHECK (
    ("is_closed" AND "opens_at" IS NULL AND "closes_at" IS NULL)
    OR (
      NOT "is_closed"
      AND "opens_at" IS NOT NULL
      AND "closes_at" IS NOT NULL
      AND "closes_at" > "opens_at"
    )
  );

ALTER TABLE "services"
  ADD CONSTRAINT "services_price_non_negative" CHECK ("price_minor" >= 0),
  ADD CONSTRAINT "services_duration_range" CHECK ("duration_min" > 0 AND "duration_min" <= 480),
  ADD CONSTRAINT "services_buffer_before_non_negative" CHECK ("buffer_before_min" >= 0),
  ADD CONSTRAINT "services_buffer_after_non_negative" CHECK ("buffer_after_min" >= 0);

ALTER TABLE "staff_schedules"
  ADD CONSTRAINT "staff_schedules_weekday_range" CHECK ("weekday" BETWEEN 0 AND 6),
  ADD CONSTRAINT "staff_schedules_ends_after_starts" CHECK ("ends_at" > "starts_at");

ALTER TABLE "staff_time_off"
  ADD CONSTRAINT "staff_time_off_ends_after_starts" CHECK ("ends_at" > "starts_at");

ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_ends_after_starts" CHECK ("ends_at" > "starts_at");

ALTER TABLE "slot_holds"
  ADD CONSTRAINT "slot_holds_ends_after_starts" CHECK ("ends_at" > "starts_at");

-- A FAQ without a question is not a FAQ.
ALTER TABLE "knowledge_entries"
  ADD CONSTRAINT "knowledge_entries_faq_needs_question"
    CHECK ("kind" <> 'faq' OR "question" IS NOT NULL);

ALTER TABLE "ai_configs"
  ADD CONSTRAINT "ai_configs_speaking_rate_range"
    CHECK ("speaking_rate" >= 0.5 AND "speaking_rate" <= 2.0),
  ADD CONSTRAINT "ai_configs_max_response_words_range"
    CHECK ("max_response_words" BETWEEN 10 AND 200),
  ADD CONSTRAINT "ai_configs_custom_instructions_length"
    CHECK ("custom_instructions" IS NULL OR char_length("custom_instructions") <= 2000),
  ADD CONSTRAINT "ai_configs_slot_granularity_allowed"
    CHECK ("slot_granularity_min" IN (5, 10, 15, 20, 30, 60)),
  ADD CONSTRAINT "ai_configs_min_notice_non_negative"
    CHECK ("min_notice_minutes" >= 0),
  ADD CONSTRAINT "ai_configs_max_advance_range"
    CHECK ("max_advance_days" BETWEEN 1 AND 365);

-- The AI disclosure floor (COMPLIANCE.md §2). A rule a business can configure away is
-- not a control, so the last line of defence is a database constraint.
--
-- This is the FLOOR, not the whole validator: the curated per-language phrase list and
-- the manual-approval path live in application code (COMPLIANCE.md §2.1, point 1).
-- A regex over /\bAI\b/ alone is too weak — "Air Conditioning" passes it — so this
-- matches whole disclosure phrases only.
ALTER TABLE "ai_configs"
  ADD CONSTRAINT "ai_configs_greeting_contains_disclosure" CHECK (
    "greeting_template" ILIKE ANY (ARRAY[
      '%AI assistant%',
      '%AI receptionist%',
      '%automated assistant%',
      '%virtual assistant%',
      '%AI सहायक%',
      '%एआई असिस्टेंट%',
      '%वर्चुअल असिस्टेंट%',
      '%स्वचालित सहायक%'
    ])
  );

-- ===========================================================================
-- 2. Partial and expression indexes
--
-- Prisma has no syntax for a WHERE clause on an index, nor for GiST/HNSW methods.
-- These are therefore invisible to `prisma migrate dev`'s drift detection: when it
-- proposes a migration that DROPs one of them, delete that line. See packages/db/README.md.
-- ===========================================================================

CREATE INDEX "businesses_status_idx" ON "businesses" ("status") WHERE "deleted_at" IS NULL;

CREATE INDEX "services_tenant_active_idx"
  ON "services" ("business_id", "is_active", "sort_order")
  WHERE "deleted_at" IS NULL;

CREATE INDEX "staff_tenant_active_idx"
  ON "staff" ("business_id", "is_active")
  WHERE "deleted_at" IS NULL;

CREATE INDEX "appointments_status_idx"
  ON "appointments" ("business_id", "status", "starts_at")
  WHERE "status" IN ('scheduled', 'confirmed');

CREATE INDEX "appointments_call_idx"
  ON "appointments" ("call_id")
  WHERE "call_id" IS NOT NULL;

CREATE INDEX "slot_holds_call_idx"
  ON "slot_holds" ("call_id")
  WHERE "consumed_at" IS NULL;

CREATE INDEX "slot_holds_sweep_idx"
  ON "slot_holds" ("expires_at")
  WHERE "consumed_at" IS NULL;

-- The watchdog runs every 30 s forever. It must not seq-scan a growing table.
CREATE INDEX "calls_open_idx"
  ON "calls" ("state", "last_activity_at")
  WHERE "state" NOT IN ('ended', 'transferred', 'voicemail');

CREATE INDEX "calls_recording_gc_idx"
  ON "calls" ("recording_delete_after")
  WHERE "recording_url" IS NOT NULL;

-- One live subscription per business, enforced by the database rather than by hope.
CREATE UNIQUE INDEX "subscriptions_one_live_per_business"
  ON "subscriptions" ("business_id")
  WHERE "status" IN ('trialing', 'active', 'past_due');

-- So the availability query can use `&&` against a time-off window.
CREATE INDEX "staff_time_off_range_idx"
  ON "staff_time_off"
  USING gist (tstzrange("starts_at", "ends_at", '[)'));

-- At v1 volumes a sequential scan inside one tenant is fine. Create it anyway: it
-- costs nothing now and avoids a migration when a tenant uploads 500 paragraphs (ADR-005).
CREATE INDEX "knowledge_embedding_idx"
  ON "knowledge_entries"
  USING hnsw ("embedding" vector_cosine_ops);

-- ===========================================================================
-- 3. Generated columns
--
-- GENERATED ALWAYS ... STORED means application code cannot set `starts_at` and the
-- range inconsistently, because it cannot set the range at all.
-- ===========================================================================

-- NULL when the appointment does not occupy the calendar. Rows where the indexed
-- expression is NULL are invisible to a GiST exclusion constraint, so cancelling frees
-- the slot in the same UPDATE — no trigger, no cleanup job. DATABASE.md §4.3.
ALTER TABLE "appointments"
  ADD COLUMN "active_range" tstzrange
  GENERATED ALWAYS AS (
    CASE
      WHEN "status" IN ('scheduled', 'confirmed')
      THEN tstzrange("starts_at", "ends_at", '[)')
      ELSE NULL
    END
  ) STORED;

ALTER TABLE "slot_holds"
  ADD COLUMN "live_range" tstzrange
  GENERATED ALWAYS AS (
    CASE
      WHEN "consumed_at" IS NULL
      THEN tstzrange("starts_at", "ends_at", '[)')
      ELSE NULL
    END
  ) STORED;

-- ===========================================================================
-- 4. Exclusion constraints — how double-booking is actually prevented
--
-- `btree_gist` (created in the init migration) is what lets `staff_id WITH =`, a scalar
-- equality, share a GiST index with a range overlap. Plain GiST has no operator class
-- for `uuid =`.
--
-- Bounds are '[)' — inclusive start, exclusive end — so a 15:00–16:00 and a 16:00–17:00
-- appointment do NOT collide. With the default '[]' back-to-back bookings, the normal
-- case for this market, would be impossible.
--
-- `business_id` is deliberately absent: `staff_id` is globally unique and belongs to
-- exactly one business, so adding it would widen the index for no benefit.
--
-- Buffers are NOT in the range. They are availability policy, not calendar occupancy.
--
-- A violation raises SQLSTATE 23P01, which every write path maps to
-- { ok: false, code: 'SLOT_TAKEN', retryable: false }.
-- ===========================================================================

ALTER TABLE "appointments"
  ADD CONSTRAINT "appointments_no_overlap"
  EXCLUDE USING gist ("staff_id" WITH =, "active_range" WITH &&);

-- A hold must block other holds as well as other bookings, or check_availability
-- running in two concurrent calls offers 15:30 to both callers.
--
-- The WHERE predicate and the CASE overlap on purpose: the predicate keeps the index
-- small (only live holds), the CASE makes consumption free the slot before the sweeper
-- runs. `expires_at` is not in the predicate and cannot be — a constraint predicate
-- must be IMMUTABLE and now() is not. DATABASE.md §4.5 lists the four mitigations.
ALTER TABLE "slot_holds"
  ADD CONSTRAINT "slot_holds_no_overlap"
  EXCLUDE USING gist ("staff_id" WITH =, "live_range" WITH &&)
  WHERE ("consumed_at" IS NULL);

-- ===========================================================================
-- 5. service_staff — the one tenant-adjacent table without business_id
--
-- Safe because it is unreachable except through a scoped parent, but only if both
-- parents are in fact the same tenant. Assert it.
-- ===========================================================================

CREATE OR REPLACE FUNCTION "service_staff_same_business"() RETURNS trigger AS $$
DECLARE
  service_business uuid;
  staff_business   uuid;
BEGIN
  SELECT "business_id" INTO service_business FROM "services" WHERE "id" = NEW."service_id";
  SELECT "business_id" INTO staff_business   FROM "staff"    WHERE "id" = NEW."staff_id";

  IF service_business IS DISTINCT FROM staff_business THEN
    RAISE EXCEPTION
      'service_staff would link tenants: service % belongs to %, staff % belongs to %',
      NEW."service_id", service_business, NEW."staff_id", staff_business
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "service_staff_same_business_trg"
  BEFORE INSERT OR UPDATE ON "service_staff"
  FOR EACH ROW EXECUTE FUNCTION "service_staff_same_business"();

-- ===========================================================================
-- 6. Append-only tables
--
-- Erasing the consent log destroys your own defence. A consent *withdrawal* is a new
-- row with granted = false, never an edit.
--
-- DEVIATION from DATABASE.md 3.21/3.22, which specifies:
--
--     CREATE RULE consent_events_no_update AS ON UPDATE TO consent_events
--       DO INSTEAD NOTHING;
--
-- That rule cannot coexist with the foreign keys the same document specifies.
-- A rewrite rule rewrites *every* UPDATE and DELETE on the table, including the ones
-- Postgres issues itself to maintain referential integrity. So:
--
--   consent_events.call_id ON DELETE SET NULL   the RI update is rewritten to nothing,
--   consent_events.customer_id  "     "         RI re-checks, still sees the reference,
--   audit_logs.actor_user_id    "     "         and aborts the parent DELETE with
--   audit_logs.business_id                      XX000 "referential integrity query ...
--                                               gave unexpected result".
--
-- The observable effect is that no users row and no businesses row can ever be
-- deleted once it has been audited — the documented SET NULL behaviour becomes
-- unreachable, and so does any retention purge, since the rule binds the owner too.
--
-- Append-only is therefore enforced by privilege instead. It is the stronger half of
-- the original anyway: the application connects as nova_app, and nova_app holds no
-- UPDATE or DELETE on these two tables, so the application cannot rewrite history by
-- any statement it can construct. RI cascades are unaffected because Postgres runs
-- them as the table owner with permission checks skipped, and a retention job run by
-- the owner can still purge rows past their floor.
-- ===========================================================================

REVOKE UPDATE, DELETE ON "consent_events" FROM PUBLIC;
REVOKE UPDATE, DELETE ON "audit_logs" FROM PUBLIC;

-- The application role, if this deployment uses one (see packages/db/scripts/bootstrap.ts).
-- Guarded so the migration also runs against a database where it does not exist.
-- bootstrap.ts repeats these revokes, because GRANTs issued after this migration
-- (a later table, a re-run of bootstrap) would otherwise hand the privilege back.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nova_app') THEN
    REVOKE UPDATE, DELETE ON "consent_events" FROM "nova_app";
    REVOKE UPDATE, DELETE ON "audit_logs" FROM "nova_app";
  END IF;
END $$;

-- ===========================================================================
-- 7. Row Level Security
--
-- FORCE matters: without it the role that owns the table — usually the role the
-- application connects as — bypasses RLS entirely and the policy is decorative.
--
-- WITH CHECK matters: USING alone filters reads. Without it a tenant can INSERT a row
-- belonging to someone else.
--
-- NULLIF(current_setting('app.business_id', true), '') is the whole failure mode in one
-- expression, and both halves are load-bearing:
--
--   the `true` argument   makes current_setting return NULL instead of raising when the
--                         setting was never defined on this connection
--   the NULLIF            handles the case that is easy to miss. set_config(..., true)
--                         is transaction-local, so when the transaction ends the GUC
--                         does not become undefined again — it resets to the EMPTY
--                         STRING. On a pooled connection the very next unscoped query
--                         then evaluates ''::uuid and fails with 22P02 instead of
--                         returning nothing.
--
-- The result is NULL either way, `business_id = NULL` is NULL, and the row is filtered
-- out: unscoped queries return NOTHING, not EVERYTHING, and never an error from the
-- policy itself. That is the correct failure direction.
-- packages/db/src/tenant.ts turns silent-empty into loud-throw.
--
-- Not listed here, deliberately: users, accounts, sessions, verification_tokens
-- (identity, reachable only through memberships), agencies (scoped by owner_user_id),
-- and service_staff (reachable only through scoped parents, §5 above).
--
-- A superuser and any role with BYPASSRLS ignore all of this. The application role
-- must have neither.
-- ===========================================================================

-- `businesses` is scoped by its own primary key, not by a business_id column.
ALTER TABLE "businesses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "businesses" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "businesses"
  USING ("id" = NULLIF(current_setting('app.business_id', true), '')::uuid)
  WITH CHECK ("id" = NULLIF(current_setting('app.business_id', true), '')::uuid);

DO $$
DECLARE
  tenant_table text;
BEGIN
  FOREACH tenant_table IN ARRAY ARRAY[
    'memberships',
    'business_hours',
    'holidays',
    'services',
    'staff',
    'staff_schedules',
    'staff_time_off',
    'customers',
    'appointments',
    'slot_holds',
    'calls',
    'transcript_segments',
    'tool_invocations',
    'leads',
    'knowledge_entries',
    'ai_configs',
    'phone_numbers',
    'subscriptions',
    'usage_records',
    'spend_guards',
    'consent_events',
    'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tenant_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tenant_table);
    EXECUTE format(
      $policy$
        CREATE POLICY "tenant_isolation" ON %I
          USING ("business_id" = NULLIF(current_setting('app.business_id', true), '')::uuid)
          WITH CHECK ("business_id" = NULLIF(current_setting('app.business_id', true), '')::uuid)
      $policy$,
      tenant_table
    );
  END LOOP;
END $$;

-- ===========================================================================
-- 8. The identity scope
--
-- "Which businesses does this person belong to?" is asked *before* a business has been
-- chosen, so it cannot run inside a tenant scope — and the answer is the input to the
-- middleware that resolves /app/[businessSlug]. Without a second policy the login flow
-- would need a connection that bypasses RLS, which is the crack every multi-tenant leak
-- eventually comes through.
--
-- So: a second permissive policy keyed on `app.user_id`, set by withUser() in
-- packages/db/src/tenant.ts. Permissive policies are OR'd, so this widens reads to
-- exactly the caller's own memberships and the businesses those memberships name.
--
-- USING only, no WITH CHECK: this policy must never authorise a write. Inserts and
-- updates remain governed by `tenant_isolation`, which does have one.
-- ===========================================================================

CREATE POLICY "identity_memberships" ON "memberships"
  FOR SELECT
  USING ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);

CREATE POLICY "identity_businesses" ON "businesses"
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM "memberships" m
       WHERE m."business_id" = "businesses"."id"
         AND m."user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid
    )
  );
