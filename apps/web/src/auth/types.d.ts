/**
 * Session shape. Auth.js's default `Session` has no user id and no notion of a tenant;
 * both are required on every dashboard request, so they are declared once here rather
 * than cast at each call site.
 */

import type { SessionMembership } from './memberships'

declare module 'next-auth' {
  interface Session {
    user: {
      id: string
      email?: string | null
      name?: string | null
      image?: string | null
    }
    /** Every business this user may open, resolved server-side. Never trusted from the client. */
    memberships: SessionMembership[]
  }
}

export {}
