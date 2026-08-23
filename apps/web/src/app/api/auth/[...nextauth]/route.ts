/**
 * Auth.js route handler — the OAuth callback endpoints for Google.
 *
 * Node runtime, not edge: database sessions mean every callback writes a row through
 * Prisma, and Prisma does not run on the edge runtime.
 */

import { handlers } from '@/auth'

export const runtime = 'nodejs'
export const { GET, POST } = handlers
