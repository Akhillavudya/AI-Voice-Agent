/**
 * What the dashboard middleware decides, tested without a browser.
 *
 * The requirement is narrow and easy to get wrong: /app/[businessSlug] must be a 404 for
 * a business you are not a member of, and that 404 must be indistinguishable from the
 * 404 for a slug nobody ever registered. Anything else lets someone enumerate the
 * tenant list one guess at a time.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma, withTenant } from '@nova/db'
import { loadMemberships, resolveMembership } from '@/auth/memberships'
import { landingPath, safeRedirect } from '@/auth/redirects'

interface Fixture {
  readonly businessId: string
  readonly slug: string
  readonly userId: string
}

const suffix = randomUUID().slice(0, 8)

async function createBusinessWithOwner(label: string): Promise<Fixture> {
  const businessId = randomUUID()
  const userId = randomUUID()
  const slug = `${label}-${suffix}`

  await prisma.user.create({
    data: { id: userId, email: `${label}-${suffix}@nova.test`, name: `${label} owner` },
  })

  await withTenant(businessId, async (tx) => {
    await tx.business.create({
      data: {
        id: businessId,
        name: `${label} ${suffix}`,
        slug,
        industry: 'gym',
        timezone: 'Asia/Kolkata',
        status: 'active',
      },
    })
    await tx.membership.create({ data: { businessId, userId, role: 'owner' } })
  })

  return { businessId, slug, userId }
}

let alpha: Fixture
let beta: Fixture

beforeAll(async () => {
  alpha = await createBusinessWithOwner('alpha')
  beta = await createBusinessWithOwner('beta')
})

afterAll(async () => {
  for (const fixture of [alpha, beta]) {
    await withTenant(fixture.businessId, async (tx) => {
      await tx.business.deleteMany({ where: { id: fixture.businessId } })
    })
  }
  await prisma.user.deleteMany({ where: { id: { in: [alpha.userId, beta.userId] } } })
  await prisma.$disconnect()
})

describe('resolveMembership', () => {
  it('resolves a slug the user is a member of', async () => {
    const membership = await resolveMembership(alpha.userId, alpha.slug)

    expect(membership?.businessId).toBe(alpha.businessId)
    expect(membership?.role).toBe('owner')
    expect(membership?.businessSlug).toBe(alpha.slug)
  })

  it("returns nothing for another tenant's slug", async () => {
    // Middleware turns this into a 404. Not a 403: a 403 confirms the slug exists.
    expect(await resolveMembership(alpha.userId, beta.slug)).toBeUndefined()
  })

  it('is indistinguishable from a slug that does not exist', async () => {
    const foreign = await resolveMembership(alpha.userId, beta.slug)
    const imaginary = await resolveMembership(alpha.userId, `no-such-business-${suffix}`)

    expect(foreign).toEqual(imaginary)
  })

  it('returns nothing for a user with no memberships at all', async () => {
    const stranger = randomUUID()
    await prisma.user.create({ data: { id: stranger, email: `stranger-${stranger}@nova.test` } })

    try {
      expect(await resolveMembership(stranger, alpha.slug)).toBeUndefined()
    } finally {
      await prisma.user.deleteMany({ where: { id: stranger } })
    }
  })
})

describe('loadMemberships', () => {
  it('lists only the memberships the user holds', async () => {
    const memberships = await loadMemberships(alpha.userId)

    expect(memberships).toHaveLength(1)
    expect(memberships[0]?.businessSlug).toBe(alpha.slug)
  })

  it('lists both when a user belongs to two businesses', async () => {
    await withTenant(beta.businessId, async (tx) => {
      await tx.membership.create({
        data: { businessId: beta.businessId, userId: alpha.userId, role: 'manager' },
      })
    })

    try {
      const memberships = await loadMemberships(alpha.userId)
      expect(memberships.map((m) => m.businessSlug).sort()).toEqual([alpha.slug, beta.slug].sort())
      expect(memberships.find((m) => m.businessSlug === beta.slug)?.role).toBe('manager')
    } finally {
      await withTenant(beta.businessId, async (tx) => {
        await tx.membership.deleteMany({
          where: { businessId: beta.businessId, userId: alpha.userId },
        })
      })
    }
  })
})

describe('post-login destination', () => {
  it('sends a single-business user straight into that business', async () => {
    const memberships = await loadMemberships(alpha.userId)
    expect(landingPath(memberships)).toBe(`/app/${alpha.slug}`)
  })

  it('sends everyone else to the picker', () => {
    expect(landingPath([])).toBe('/app')
  })

  it('refuses to redirect off-site', () => {
    // `//evil.example` is protocol-relative: browsers follow it off-site, and it passes
    // a naive startsWith('/') check.
    expect(safeRedirect('//evil.example/app')).toBe('/app')
    expect(safeRedirect('https://evil.example')).toBe('/app')
    expect(safeRedirect('/\\evil.example')).toBe('/app')
    expect(safeRedirect(undefined)).toBe('/app')
    expect(safeRedirect('')).toBe('/app')
  })

  it('keeps a same-site path', () => {
    expect(safeRedirect('/app/luxe-fitness/calls')).toBe('/app/luxe-fitness/calls')
  })
})
