/**
 * telephony provider — interface, implementations, and a mock that actually works.
 *
 * PROVIDER_MODE=mock must give a fully functional product with zero API keys
 * (CLAUDE.md #5). The mock is not a stub; it is a first-class implementation.
 */

export const CONCERN = 'telephony' as const
