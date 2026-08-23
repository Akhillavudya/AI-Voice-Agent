/**
 * Next.js configuration.
 *
 * Two things here are load-bearing and neither is cosmetic:
 *
 *   loadNearestEnvFile   Next loads `.env` relative to the app directory, and this is a
 *                        pnpm workspace with one `.env` at the root. Without this, the
 *                        dev server starts with no DATABASE_URL and fails on the first
 *                        query rather than at boot.
 *   transpilePackages    workspace packages ship TypeScript source, not build output.
 *
 * middleware.ts declares `export const runtime = 'nodejs'` — it resolves a membership
 * out of Postgres, and neither Prisma nor a database session can run on the edge. Node
 * middleware needs no config flag in Next 15.5; it is stable.
 */

import type { NextConfig } from 'next'
import { loadNearestEnvFile } from '@nova/config/env'

loadNearestEnvFile()

const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@nova/config', '@nova/core', '@nova/db', '@nova/providers', '@nova/ui'],
  typedRoutes: false,
}

export default config
