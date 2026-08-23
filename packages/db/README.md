# @nova/db

Prisma schema, migrations, seed, and the tenant scope. Everything that touches Postgres
starts here.

The design and the reasoning behind it are in `docs/DATABASE.md`. This file is the
operational half: how to run it, and the three things that will bite you if nobody wrote
them down.

## Setup

```bash
docker compose up -d              # Postgres 16 + pgvector on :5434, Redis on :6380
pnpm --filter @nova/db db:setup   # bootstrap → migrate → generate → seed
pnpm --filter @nova/db test
```

`db:setup` is the four steps below in order, and each is runnable on its own:

| Script         | What it does                                                   |
| -------------- | -------------------------------------------------------------- |
| `db:bootstrap` | creates the least-privilege `nova_app` role and grants it      |
| `db:deploy`    | applies migrations (`migrate deploy` — never resets)           |
| `db:generate`  | regenerates the Prisma client                                  |
| `db:seed`      | seeds Luxe Fitness Studio, the demo tenant                     |
| `db:migrate`   | `migrate dev` — development only, read the drift section first |
| `db:studio`    | Prisma Studio                                                  |

## Two connection strings, and why

```
DATABASE_URL=postgresql://nova_app:...     # the application. NOSUPERUSER NOBYPASSRLS
DIRECT_URL=postgresql://postgres:...       # migrations, and only migrations
```

**A superuser bypasses RLS entirely.** Not "mostly" — the policies are not consulted at
all. If the application connects as the owner or as any role with `BYPASSRLS`, every
tenant policy in `20260823000100_tenancy_and_constraints` is decorative and the isolation
tests pass while production leaks. `scripts/bootstrap.ts` therefore verifies `rolsuper`
and `rolbypassrls` are both false after granting, and throws if they are not, and
`tests/tenant-isolation.test.ts` asserts the same thing about whatever connection the
test suite is actually using.

`FORCE ROW LEVEL SECURITY` is on every tenant table for the same reason at one remove:
without `FORCE`, the role that _owns_ a table skips its policies.

## Using the tenant scope

Every query against a tenant table runs inside a scope, or throws:

```ts
import { withTenant } from '@nova/db'

const appointments = await withTenant(businessId, async (tx) =>
  tx.appointment.findMany({ where: { startsAt: { gte: from } } }),
)
```

`withTenant` opens a transaction, sets `app.business_id` inside it with
`set_config(..., true)`, and runs your function with the transaction client. RLS does the
filtering; the guard extension exists so that forgetting the scope is a loud
`TenantScopeError` naming the model rather than a silently empty result.

`withUser(userId, fn)` is the one exception, for the identity question that necessarily
precedes choosing a business — "which businesses is this person a member of?". It sets
`app.user_id` and reaches exactly two tables, `memberships` and `businesses`, restricted
to that user's own rows by the `identity_*` policies. `apps/web`'s session callback and
its dashboard middleware are the only callers.

**Known limit, stated rather than hidden.** The guard detects the _absence_ of a scope,
not the use of the wrong client: calling `prisma.appointment.findMany()` from inside
`withTenant` passes the guard, runs on a different connection where `app.business_id` is
unset, and is then caught by RLS — quietly, as zero rows. Use the `tx` you were handed.

## Three things the schema file cannot express

`prisma migrate dev` regenerates a migration by diffing the schema against a shadow
database. Three pieces of `20260823000100_tenancy_and_constraints` have no
representation in `schema.prisma`, so a regenerated migration **drops them**:

1. **The generated columns.** `appointments.active_range` and `slot_holds.live_range` are
   `GENERATED ALWAYS AS (...) STORED`. Prisma sees `Unsupported("tstzrange")?` and knows
   only that a column exists.
2. **The exclusion constraints and partial indexes.** `appointments_no_overlap`,
   `slot_holds_no_overlap`, the `WHERE` clauses on the partial indexes, the GiST index on
   `staff_time_off`, and the HNSW index on `knowledge_entries.embedding`.
3. **The RLS policies, the `service_staff` trigger, and the append-only grants.**

`prisma migrate diff` against this database will therefore always report the same small
set of "drift" (a dropped HNSW index, two `DROP DEFAULT`s). That output is expected and
means nothing is wrong.

**So: write schema changes as a new hand-written migration** — `migrate dev --create-only`
and then edit, or a new folder with your own SQL. Never let `migrate dev` rewrite the
existing ones. `pnpm db:deploy` applies whatever is on disk and never rewrites anything,
which is why it is what CI and production run.

## Append-only: a documented deviation

`docs/DATABASE.md` §3.21 and §3.22 specify rewrite rules on `consent_events` and
`audit_logs`:

```sql
CREATE RULE consent_events_no_delete AS ON DELETE TO consent_events DO INSTEAD NOTHING;
```

Those rules cannot coexist with the foreign keys the same document specifies. A rewrite
rule rewrites _every_ UPDATE and DELETE on the table, including the ones Postgres issues
to itself to maintain referential integrity. `consent_events.call_id ON DELETE SET NULL`
then becomes unreachable: the RI update is rewritten to nothing, the constraint re-checks,
still sees the reference, and aborts the parent DELETE with

```
XX000  referential integrity query on "businesses" from constraint
       "audit_logs_business_id_fkey" on "audit_logs" gave unexpected result
HINT:  This is most likely due to a rule having rewritten the query.
```

The observable effect is that no user and no business can ever be deleted once it has been
audited, and no retention purge can run, because the rule binds the owner too.

Append-only is enforced by privilege instead — `REVOKE UPDATE, DELETE` from `PUBLIC` and
from `nova_app`. That is the half that was doing the real work anyway: the application
cannot rewrite history by any statement it can construct, RI cascades still work because
Postgres runs them as the table owner with permission checks skipped, and a retention job
run by the owner can still purge past its floor. `tests/append-only.test.ts` holds the
substitution to that promise, and `audit_logs.business_id` was changed from `CASCADE` to
`SET NULL` so that deleting a business no longer erases the record that it existed.

## Tests

They run against a real Postgres, not a mock. There is no faking a GiST exclusion
constraint, a generated column, or an RLS policy — a fake would only ever test the fake.

```bash
pnpm --filter @nova/db test
```

`vitest.config.ts` sets `fileParallelism: false`: the suite takes seconds either way, and
a failure in one file is far easier to read when it is the only thing touching the
database.
