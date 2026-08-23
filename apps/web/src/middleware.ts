/**
 * Dashboard gate: /app/[businessSlug] must resolve to a membership held by the signed-in
 * user, or the request 404s.
 *
 * Two things are deliberate.
 *
 * 404, not 403.  A 403 says "this business exists and you are not in it", which turns
 *                the URL bar into a tenant directory: guess slugs, keep the ones that
 *                come back forbidden. A slug you cannot open is indistinguishable from a
 *                slug nobody registered.
 *
 * Node runtime.  Sessions live in Postgres and memberships are read through RLS, so this
 *                needs Prisma. Edge middleware cannot do either — hence
 *                `experimental.nodeMiddleware` in next.config.ts.
 *
 * Middleware cannot render, only redirect or rewrite, so a miss rewrites to
 * `/not-found-404`, a route whose entire body is `notFound()`. The URL the user typed
 * stays in the address bar and the status is a real 404.
 */

import { NextResponse, type NextRequest } from 'next/server'
import { SESSION_COOKIE_NAME } from '@/auth/cookies'
import { resolveMembership } from '@/auth/memberships'
import { readSession } from '@/auth/session'

export const runtime = 'nodejs'

export const config = {
  matcher: ['/app', '/app/:path*'],
}

/** Headers the dashboard reads instead of re-running the membership query per layout. */
export const BUSINESS_ID_HEADER = 'x-nova-business-id'
export const BUSINESS_ROLE_HEADER = 'x-nova-business-role'
export const USER_ID_HEADER = 'x-nova-user-id'

function toLogin(request: NextRequest): NextResponse {
  const url = new URL('/login', request.url)
  // Only the path, never the full URL: `redirectTo` is echoed into a form field, and an
  // absolute value there is an open redirect waiting for someone to paste a link.
  url.searchParams.set('redirectTo', request.nextUrl.pathname + request.nextUrl.search)

  const response = NextResponse.redirect(url)
  response.cookies.delete(SESSION_COOKIE_NAME)
  return response
}

function notFound(request: NextRequest): NextResponse {
  return NextResponse.rewrite(new URL('/not-found-404', request.url))
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value
  if (token === undefined) return toLogin(request)

  const session = await readSession(token)
  if (session === null) return toLogin(request)

  const segments = request.nextUrl.pathname.split('/').filter(Boolean)
  const slug = segments[1]

  // `/app` itself is the business picker: signed in is the only requirement.
  if (slug === undefined) {
    return withIdentity(request, session.userId)
  }

  const membership = await resolveMembership(session.userId, slug)
  if (membership === undefined) return notFound(request)

  return withIdentity(request, session.userId, membership.businessId, membership.role)
}

function withIdentity(
  request: NextRequest,
  userId: string,
  businessId?: string,
  role?: string,
): NextResponse {
  const headers = new Headers(request.headers)
  // Strip anything a client sent under these names before setting our own. A forged
  // x-nova-business-id would otherwise be a one-header tenant switch.
  headers.delete(BUSINESS_ID_HEADER)
  headers.delete(BUSINESS_ROLE_HEADER)
  headers.delete(USER_ID_HEADER)

  headers.set(USER_ID_HEADER, userId)
  if (businessId !== undefined) headers.set(BUSINESS_ID_HEADER, businessId)
  if (role !== undefined) headers.set(BUSINESS_ROLE_HEADER, role)

  return NextResponse.next({ request: { headers } })
}
