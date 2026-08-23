/**
 * Creates the least-privilege application role that RLS depends on, and grants it
 * exactly what it needs.
 *
 * Why this is a script and not a migration: roles are cluster-level, not schema-level.
 * A migration that creates a role would run once per database and fail on a managed
 * provider where the role already exists, or where the migrating user may not create
 * roles at all. This is an operator step, run once per environment.
 *
 * Why it matters: `FORCE ROW LEVEL SECURITY` makes RLS apply to the table owner, but
 * *nothing* makes it apply to a superuser or to a role with BYPASSRLS. If the
 * application connects as `postgres`, every policy in the schema is decorative. This
 * script creates `nova_app` as NOSUPERUSER NOBYPASSRLS and then verifies it.
 *
 * Run order for a fresh database:
 *     docker compose up -d
 *     pnpm db:bootstrap     <- this, using DIRECT_URL (owner)
 *     pnpm db:migrate       <- prisma, using DIRECT_URL (owner)
 *     pnpm db:seed          <- using DATABASE_URL (nova_app, RLS enforced)
 *
 * Bootstrap runs BEFORE migrate on purpose: ALTER DEFAULT PRIVILEGES only affects
 * objects created afterwards, so running it first is what grants the application role
 * access to every table the migration is about to create.
 */

import { PrismaClient } from '@prisma/client'
import { loadDotEnvFile } from '@nova/config/env'

loadDotEnvFile('../../.env')

/** Escape a Postgres string literal. Doubling the quote is the whole of it. */
function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

/** Escape a Postgres identifier. */
function ident(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

interface AppRole {
  readonly name: string
  readonly password: string
}

function parseAppRole(databaseUrl: string): AppRole {
  const url = new URL(databaseUrl)
  const name = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)

  if (!name) throw new Error('DATABASE_URL has no username; cannot derive the application role')
  if (!password) throw new Error(`DATABASE_URL has no password for role "${name}"`)

  return { name, password }
}

async function main(): Promise<void> {
  const appUrl = process.env['DATABASE_URL']
  const ownerUrl = process.env['DIRECT_URL'] ?? appUrl

  if (!appUrl) throw new Error('DATABASE_URL is not set')
  if (!ownerUrl) throw new Error('DIRECT_URL is not set')

  const app = parseAppRole(appUrl)
  const owner = new URL(ownerUrl)
  const ownerRole = decodeURIComponent(owner.username)
  const database = owner.pathname.replace(/^\//, '')

  if (app.name === ownerRole) {
    console.warn(
      `\n  ! DATABASE_URL and DIRECT_URL use the same role ("${app.name}").\n` +
        '    RLS still applies if that role owns the tables (FORCE ROW LEVEL SECURITY),\n' +
        '    but not if it is a superuser. Point DATABASE_URL at a dedicated role.\n',
    )
  }

  const prisma = new PrismaClient({ datasources: { db: { url: ownerUrl } } })

  try {
    // Idempotent: create if absent, then assert the properties either way. An existing
    // role that someone made a superuser gets fixed rather than silently trusted.
    await prisma.$executeRawUnsafe(`
      DO $bootstrap$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${literal(app.name)}) THEN
          EXECUTE 'CREATE ROLE ' || ${literal(ident(app.name))} || ' LOGIN';
        END IF;
      END
      $bootstrap$;
    `)

    await prisma.$executeRawUnsafe(
      `ALTER ROLE ${ident(app.name)} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE ` +
        `PASSWORD ${literal(app.password)}`,
    )

    await prisma.$executeRawUnsafe(
      `GRANT CONNECT ON DATABASE ${ident(database)} TO ${ident(app.name)}`,
    )
    await prisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${ident(app.name)}`)

    // Existing objects (a re-run against an already-migrated database) ...
    await prisma.$executeRawUnsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ident(app.name)}`,
    )
    await prisma.$executeRawUnsafe(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ident(app.name)}`,
    )

    // ... and everything the owner creates from here on, which is the important half.
    await prisma.$executeRawUnsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${ident(ownerRole)} IN SCHEMA public ` +
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ident(app.name)}`,
    )
    await prisma.$executeRawUnsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${ident(ownerRole)} IN SCHEMA public ` +
        `GRANT USAGE, SELECT ON SEQUENCES TO ${ident(app.name)}`,
    )

    // The append-only tables. Re-asserted here because the GRANT above is broad and
    // this script may run after the migration that first revoked these.
    for (const table of ['consent_events', 'audit_logs']) {
      const exists = await prisma.$queryRawUnsafe<{ exists: boolean }[]>(
        `SELECT to_regclass(${literal(`public.${table}`)}) IS NOT NULL AS exists`,
      )
      if (exists[0]?.exists) {
        await prisma.$executeRawUnsafe(
          `REVOKE UPDATE, DELETE ON ${ident(table)} FROM ${ident(app.name)}`,
        )
      }
    }

    const [check] = await prisma.$queryRawUnsafe<{ rolsuper: boolean; rolbypassrls: boolean }[]>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ${literal(app.name)}`,
    )

    if (!check) throw new Error(`role "${app.name}" was not created`)
    if (check.rolsuper || check.rolbypassrls) {
      throw new Error(
        `role "${app.name}" has superuser or BYPASSRLS. Every RLS policy in this schema ` +
          'would be decorative. Refusing to report success.',
      )
    }

    console.log(
      `  ok  role "${app.name}" is present, NOSUPERUSER NOBYPASSRLS, and granted on ` +
        `database "${database}".`,
    )
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((error: unknown) => {
  console.error('\n  x db:bootstrap failed\n')
  console.error(error)
  process.exit(1)
})
