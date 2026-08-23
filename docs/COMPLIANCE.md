# COMPLIANCE.md

India compliance for an inbound AI receptionist. Consent model, the `consent_events`
schema, retention, and the data-subject-rights endpoints.

This is a real requirement and a real differentiator. When you sell, the compliance page
closes deals — a salon owner does not want to read it, but their lawyer nephew does.

> **Not legal advice.** Have an Indian lawyer review this before you take paying
> customers. This document describes what the software does, which is a prerequisite for
> compliance, not a substitute for it.

---

## 1. Which regimes apply

Indian voice AI sits under several overlapping regimes. For **inbound-only** receptionist
calls, two matter and two mostly do not.

| Regime                              | Applies?                   | What it means here                                                                                                                                                                                                                                                                              |
| ----------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **DPDP Act 2023 + DPDP Rules 2025** | **Yes, directly**          | Consent must be free, specific, informed, unambiguous, and obtained **before** processing, with an itemised plain-language notice. Rules were notified 13 Nov 2025 with phased commencement; substantive obligations land in 2027. Reported penalties run to ₹250 crore for serious violations. |
| **TRAI (DLT, 140/160 series, DND)** | **Largely not, today**     | TRAI governs whether you may _place_ a commercial call. Inbound-only receptionist calls sidestep it. The moment outbound reminders are added you are in DLT territory — which is exactly why outbound is out of v1 scope (MASTER-PLAN 1.4).                                                     |
| IT Act / SPDI Rules                 | Residually                 | Superseded in practice by DPDP for personal data, still relevant for security practices.                                                                                                                                                                                                        |
| Sectoral (health, finance)          | Only if a tenant is in one | A diagnostic lab tenant handles health data. Flag it in onboarding; do not silently accept the extra risk.                                                                                                                                                                                      |

**Build the consent infrastructure now even though enforcement is 2027.** Retrofitting
consent onto two years of recorded calls is not a feature; it is a data deletion project.

### 1.1 Who is who

| Role               | Party                                                          |
| ------------------ | -------------------------------------------------------------- |
| Data Principal     | the caller                                                     |
| **Data Fiduciary** | **your customer** — the salon, clinic, gym                     |
| **Data Processor** | **you** — Nova Reception                                       |
| Sub-processors     | OpenAI, Exotel, Neon, Upstash, Cloudflare R2, Resend, Razorpay |

You process on the Fiduciary's instructions. That means: your customer decides retention
and recording policy within the floors you enforce, your customer answers the caller's
rights requests, and you provide the machinery to honour them. Ship a **DPA template**
that says this, and list the sub-processors in it (§8).

---

## 2. AI disclosure — the first sentence

**The caller must be told they are speaking with an AI in the first utterance.** Not a
checkbox on a website. Not the second sentence. Not "if asked".

```
"Thanks for calling Luxe Salon — you're speaking with our AI assistant. How can I help?"
```

### 2.1 Enforcement, not documentation

A rule a business can configure away is not a control. Three enforcement points:

1. **Save-time validation.** `ai_configs.greeting_template` is validated on every write:
   it must contain a disclosure phrase. The dashboard rejects the save with an inline
   error naming the requirement, and the API route returns
   `{ error: { code: 'DISCLOSURE_REQUIRED' } }`. There is no override flag.
2. **Prompt-time.** The `[DISCLOSURE]` block in the system prompt (AGENT.md §3) instructs
   the model to use the greeting verbatim as its first sentence.
3. **Log-time.** A `consent_events` row of type `ai_disclosure` is written **after the
   greeting is actually emitted**, not when the call is created. The log records what was
   said, not what was planned. If the engine died before greeting, there is no row and
   the call is visibly non-compliant in the audit view.

The validator matches a curated phrase list per supported language (`AI assistant`,
`automated assistant`, `virtual assistant`, `AI receptionist`, and Hindi/Hinglish
equivalents), plus a manual-approval path for a business that wants different wording.
A regex over `/\bAI\b/` alone is too weak — "Air Conditioning" passes it.

### 2.2 Why `granted` is nullable for disclosure

Disclosure is a **notice**, not a consent. The caller is not asked to agree to being told
something. The row is written with `granted = true` meaning "the notice was delivered",
and the `notice_text_hash` proves what was delivered. Recording and marketing consents
are the ones where `granted` genuinely varies.

---

## 3. Recording consent — a separate, explicit step

**Default OFF, per business** (`businesses.recording_enabled = false`). This is a product
decision as much as a legal one: recording is the single largest DPDP burden in the
product and most tenants do not need it.

When a business enables it:

```
1. The agent asks, explicitly, before any audio is written:
     "We record calls to improve our service — is that okay with you?"
2. The answer is logged as a consent_events row (type='recording', granted=true|false,
   method='voice_verbal', notice_text_hash=<hash of the exact question asked>).
3. granted = true  → recording starts NOW, not from the beginning of the call.
                     The pre-consent audio is discarded, not retroactively saved.
   granted = false → the call proceeds normally, unrecorded. No pressure, no re-ask,
                     no degraded service. The agent does not mention it again.
4. Transcripts follow the same rule as recordings: a decline means no stored transcript
   text. Tool invocations and the structured outcome (appointment booked) are still
   stored — they are the service the caller asked for, processed under a different
   lawful basis than "improving our service".
```

Point 3's "recording starts NOW" is the part implementations get wrong. Buffering the
call and saving it retroactively once consent arrives means you processed audio before
consent, which is the specific thing DPDP prohibits.

Point 4's split matters and should be explained to customers: **the appointment is not
the recording.** A caller who declines recording still gets booked, and the booking
record persists, because processing necessary to deliver the service the person
requested is not the same processing as retaining a voice recording for quality review.

### 3.1 Withdrawal

Consent can be withdrawn as easily as it was given. Withdrawal is a **new
`consent_events` row** with `granted = false` — never an edit to the original row (§4.2).
On withdrawal of recording consent, the retention job deletes existing recordings for
that phone number on its next run, and the dashboard shows the pending deletion.

---

## 4. `consent_events` — the audit trail

Full column list in DATABASE.md §3.21. Shape:

```sql
CREATE TABLE consent_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
  call_id           uuid     REFERENCES calls(id)     ON DELETE SET NULL,
  customer_id       uuid     REFERENCES customers(id) ON DELETE SET NULL,
  phone             text NOT NULL,                 -- E.164, survives erasure
  type              consent_type NOT NULL,         -- ai_disclosure | recording
                                                   -- | data_processing | marketing
  granted           boolean,                       -- NULL = asked, not yet answered
  method            consent_method NOT NULL,       -- voice_verbal | voice_ivr | web_form
                                                   -- | dashboard | api | implied_inbound
  notice_text_hash  char(64) NOT NULL,             -- SHA-256 hex of the exact text used
  notice_version    text NOT NULL,                 -- 'recording-ask/v3' — human pointer
  occurred_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX consent_phone_idx ON consent_events (business_id, phone, type, occurred_at DESC);
CREATE INDEX consent_time_idx  ON consent_events (business_id, occurred_at DESC);
CREATE INDEX consent_call_idx  ON consent_events (call_id);
```

### 4.1 Why the notice-text hash is the whole point

A consent log that records **"the caller said yes at 14:32"** proves nothing. Yes to
what? A regulator's question two years later is not _did they consent_ — it is **what
were they told when they consented**.

`notice_text_hash` is `SHA-256` of the exact notice text spoken, byte for byte, after
template variables are substituted. Alongside it, an immutable `notice_templates` record
stores the full text for each `notice_version`. Together they let you prove:

> "On 2026-08-24 at 14:32 IST, the caller on +9198… was asked, verbatim: _'We record
> calls to improve our service — is that okay with you?'_ — and answered yes. Here is the
> template, here is its hash, here is the hash stored on the consent row. They match."

What the hash gives you that stored text alone does not:

| Property                     | Why it matters                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Tamper evidence**          | If someone edits the stored notice template to something more favourable, its hash no longer matches the consent rows. The mismatch is detectable and dated. You cannot quietly rewrite history. |
| **Compactness**              | A 64-character column on millions of rows, not a repeated paragraph.                                                                                                                             |
| **Version identity**         | Two businesses whose notices differ by one word have different hashes. "We ran the same notice for everyone" is provable or disprovable.                                                         |
| **Substitution proof**       | The hash covers the text **after** `{business_name}` is substituted, so it proves what _this_ caller heard, not what the template family said.                                                   |
| **Independent verification** | A regulator or an auditor can hash the text themselves. It does not require trusting your database.                                                                                              |

Store both the hash and the resolved text where practical; the hash is what makes the
text trustworthy.

### 4.2 Append-only, enforced

```sql
CREATE RULE consent_events_no_update AS ON UPDATE TO consent_events DO INSTEAD NOTHING;
CREATE RULE consent_events_no_delete AS ON DELETE TO consent_events DO INSTEAD NOTHING;
REVOKE UPDATE, DELETE ON consent_events FROM PUBLIC;
```

The foreign keys are `ON DELETE SET NULL` (calls, customers) and `ON DELETE RESTRICT`
(businesses) — never `CASCADE`. Deleting a call or erasing a customer must not destroy
the record that consent was obtained.

**Erasing the consent log destroys your own defence.** This is why erasure (§6)
explicitly preserves it, and why `consent_events.phone` is a plain text column rather
than only a FK to `customers`: after the customer row is erased, the consent record must
still be findable by the number that gave it.

---

## 5. Retention

Defaults, configurable per business with a hard floor the customer cannot go below.

| Data                                             | Default                              | Floor   | Enforced by                                                           |
| ------------------------------------------------ | ------------------------------------ | ------- | --------------------------------------------------------------------- |
| Call recordings                                  | **90 days**                          | 7 days  | `businesses.retention_recording_days`, CHECK ≥ 7                      |
| Transcript text                                  | **180 days**                         | 30 days | `businesses.retention_transcript_days`, CHECK ≥ 30                    |
| Call metadata (times, duration, intent, outcome) | 24 months                            | —       | retained; no voice content, needed for billing disputes and analytics |
| Appointments, customers, leads                   | until erased or the account closes   | —       | it is the customer's business record                                  |
| Slot holds                                       | 120 seconds                          | —       | swept                                                                 |
| Sessions                                         | on expiry                            | —       | swept                                                                 |
| `audit_logs`                                     | 7 years (`RETENTION_AUDIT_LOG_DAYS`) | 1 year  | nightly job                                                           |
| **`consent_events`**                             | **never deleted**                    | —       | no deletion path exists                                               |
| `usage_records`                                  | never deleted                        | —       | aggregates, no PII                                                    |

There is a **ceiling** as well as a floor: a business cannot set recording retention above
365 days from the dashboard. "Keep everything forever" is not a configuration option; it
is a liability a Processor should not accept by default.

### 5.1 The deletion job

`apps/worker`, nightly, per tenant, idempotent:

```
1. Recordings:  calls WHERE recording_url IS NOT NULL
                  AND recording_delete_after < now()
                → delete the R2 object, then NULL recording_url, then audit_log
                  (object first: a NULLed column with a live object is a leak;
                   a live column with a deleted object is a broken link)
2. Transcripts: transcript_segments
                  JOIN calls ON …
                WHERE calls.started_at < now() - retention_transcript_days
                  AND redacted_at IS NULL
                → SET text = '', redacted_at = now()
                  (blank the text, KEEP the row — seq, timing, role, and
                   turn_latency_ms are operational metrics with no personal content)
3. Audit logs:  DELETE WHERE created_at < now() - RETENTION_AUDIT_LOG_DAYS
4. Holds:       DELETE WHERE consumed_at IS NULL AND expires_at < now() - 5s
5. Sessions:    DELETE WHERE expires < now()
```

Each step writes its own `audit_logs` row with counts. **Retention that is documented but
not executed is worse than no policy**, because it is a written promise you are visibly
breaking. Phase 6 requires a test that proves the job actually deletes.

---

## 6. Data subject rights

Two endpoints, both scoped to one business, both keyed on **phone number** — that is the
identifier a caller has and the one the system indexes on.

### 6.1 Verification first

Neither endpoint acts on an unverified request. The caller proves control of the number
(OTP to that number), or the business owner performs the action from the dashboard on the
caller's behalf and attests to having verified them. Both paths are recorded in
`audit_logs` with the actor.

A rights endpoint that anyone can call with a phone number is a data breach with a
compliance-shaped name.

### 6.2 Export — `POST /api/v1/privacy/export`

```jsonc
// request
{ "phone": "+919876543210", "business_slug": "luxe-fitness", "verification_token": "…" }

// response (202) — generated async, delivered as a signed, expiring R2 link
{ "data": { "request_id": "…", "status": "processing", "estimated_seconds": 30 } }
```

Contents: customer record, appointments, leads, call metadata, transcripts (where
retained), recordings (where retained and consented), and the **consent history** — a
caller is entitled to see what they were told and what they agreed to.

Machine-readable JSON plus a human-readable PDF. The signed link expires in 24 hours.

### 6.3 Erasure — `POST /api/v1/privacy/erase`

The behaviour of this endpoint is the part that needs to be exactly right.

```jsonc
// request
{ "phone": "+919876543210", "business_slug": "luxe-fitness",
  "verification_token": "…", "reason": "consent_withdrawn" }

// response (200)
{ "data": {
    "request_id": "…",
    "erased": {
      "customers": 1, "leads": 2, "transcript_segments": 143,
      "recordings": 3, "calls_anonymised": 5
    },
    "preserved": {
      "consent_events": 7,
      "usage_records": "aggregate counts only",
      "appointments": 2,
      "audit_logs": 12
    },
    "completed_at": "2026-08-24T09:12:44+05:30"
} }
```

**What is nulled, in one transaction:**

| Table                 | Action                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customers`           | `name`, `email`, `notes`, `tags` → NULL/empty; `phone` → a deterministic pseudonym `+00000000000#<sha256(phone+business_salt)[0:10]>`; `erased_at = now()` |
| `leads`               | `name`, `email`, `interest`, `notes` → NULL; `phone` → same pseudonym; `erased_at = now()`                                                                 |
| `transcript_segments` | `text` → `''`, `redacted_at = now()`, for every call from that number                                                                                      |
| `calls`               | `from_number` → pseudonym, `summary` → NULL, `recording_url` → NULL after the R2 object is deleted                                                         |
| R2 objects            | deleted, hard                                                                                                                                              |

**What is preserved, and why each one:**

| Preserved                                            | Reason                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`consent_events` — every row, untouched**          | This is the record that you obtained consent lawfully. Erasing it on request destroys the only evidence that the processing you already did was permitted. The `phone` column stays, which is why it is stored plainly.                                                                                 |
| **`usage_records`**                                  | Aggregate counts per business per day. No personal data. Deleting them corrupts billing.                                                                                                                                                                                                                |
| **`appointments`**                                   | The row survives, pointed at the pseudonymised customer. It is the _business's_ record of a service delivered, needed for accounting, and it carries no PII once the customer row is nulled. The Fiduciary decides whether their own business records go; that decision is theirs, not the Processor's. |
| **`audit_logs`**                                     | Including the erasure itself. An erasure with no record of having happened cannot be demonstrated.                                                                                                                                                                                                      |
| **`calls` metadata** (times, duration, cost, intent) | Non-personal operational data once the number is pseudonymised.                                                                                                                                                                                                                                         |

**Why a deterministic pseudonym and not NULL:** the phone column is `NOT NULL` and
carries a unique constraint per business, and multiple erased customers would collide on
NULL or on a shared placeholder. A deterministic hash keeps referential integrity, keeps
the unique index valid, makes the operation **idempotent** (erasing twice produces the
same value and the same result), and lets a _re-request_ from the same number be matched
to the prior erasure without storing the original number anywhere. It is not reversible:
the salt is per business and the original is gone.

**Properties the endpoint must have:**

- **Idempotent.** Calling it twice returns the same counts and changes nothing the second
  time. `erased_at IS NOT NULL` short-circuits.
- **Transactional.** Database work in one transaction. R2 deletions after commit, retried
  by a job, tracked to completion — object storage cannot join a Postgres transaction and
  pretending otherwise leaves orphaned recordings.
- **Scoped.** One business. A caller who used two tenants erases from each; the
  businesses are separate Fiduciaries and one cannot act for the other.
- **Auditable.** One `audit_logs` row with the counts and the verification method.
- **Bounded.** Completes within the statutory response window; the async path exists for
  large histories, and the request row tracks state.

### 6.4 Opt-out to a human, always

"Talk to a person" must work at any point in any call, on the first ask, without
argument. It is in `[ESCALATION]` in the system prompt, it is a golden eval scenario, it
is reachable by DTMF `1` when speech fails, and it degrades to voicemail rather than
silence at failure-ladder level 5 (AGENT.md §5.3).

This is not only a legal nicety. A caller who cannot escape an AI tells other people
about it.

---

## 7. What the dashboard must expose

Compliance is a settings section, not a PDF nobody reads. In `/app/[slug]/settings`:

| Control            | Behaviour                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Recording toggle   | default OFF. Turning it on shows the exact question the AI will ask and requires acknowledgement                 |
| Retention sliders  | recordings 7–365 days, transcripts 30–730 days. Floors and ceilings are enforced server-side, not just in the UI |
| Consent log viewer | filter by phone, type, date. Shows the notice text and its version for every row. Export to CSV                  |
| Data requests      | export and erase by phone, with the verification flow and a history of past requests                             |
| Sub-processor list | live, with the DPA download                                                                                      |
| Disclosure preview | the greeting as the caller will hear it, with the disclosure phrase highlighted                                  |

---

## 8. Sub-processors and the DPA

Ship a DPA template your customer signs. It must name every sub-processor, what it
processes, and where.

| Sub-processor     | Processes                                      | Region                                 |
| ----------------- | ---------------------------------------------- | -------------------------------------- |
| Exotel            | call audio, caller number                      | India                                  |
| OpenAI            | call audio, transcripts, business context      | US                                     |
| Neon (PostgreSQL) | all application data                           | configurable — choose the India region |
| Upstash (Redis)   | cached business context, rate-limit counters   | configurable                           |
| Cloudflare R2     | recordings, exports                            | configurable                           |
| Resend            | notification emails, recipient addresses       | US                                     |
| Razorpay          | billing data for the **business**, not callers | India                                  |

Two things to be honest about with customers rather than discover in a procurement
questionnaire:

1. **Call audio leaves India** when `SPEECH_ENGINE=realtime` (OpenAI). DPDP does not
   currently prohibit cross-border transfer generally, but the Government may restrict
   specific countries, and some tenants (health, finance) will refuse on policy grounds.
   The `CascadedEngine` with Sarvam (ADR-004) is the answer when that comes up — a
   deployment where audio stays in India. Design decision, already made; document the
   option now, do not promise a date.
2. **A change of sub-processor requires notice** to the Fiduciary. Keep the list in the
   product, versioned, so notice is a deploy rather than an email nobody sent.

---

## 9. Phase checklist

Compliance work is spread across phases; this is where each piece lands.

| Item                                                              | Phase              |
| ----------------------------------------------------------------- | ------------------ |
| `consent_events` table, append-only rules, indexes                | 1                  |
| `businesses` retention columns + CHECK floors                     | 1                  |
| Greeting disclosure validator                                     | 3 (schema), 5 (UI) |
| `ai_disclosure` consent row written after the greeting is emitted | 4                  |
| Recording ask + consent row + start-recording-now semantics       | 4                  |
| Compliance settings section, consent log viewer                   | 5                  |
| Export and erase endpoints                                        | 5                  |
| Retention job that actually deletes, with a test                  | 6                  |
| DPA template, sub-processor page                                  | 5                  |
