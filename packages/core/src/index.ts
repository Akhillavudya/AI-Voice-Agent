/**
 * @nova/core — business logic. Availability, holds, booking, leads, calls, usage.
 *
 * Hard rules for this package (CLAUDE.md #4):
 *   - No framework imports. No React, no Next, no Fastify.
 *   - No Prisma client construction. Repositories are injected.
 *   - No concrete provider implementations. Interfaces are injected.
 *   - Every function that touches tenant data takes `businessId` first.
 *
 * Phase 2 fills this in. See docs/ARCHITECTURE.md for the dependency rules and
 * MASTER-PLAN.md section 5.3/5.4 for the availability and hold algorithms.
 */

export const PACKAGE_NAME = '@nova/core' as const
