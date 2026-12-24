/**
 * @nova/providers — every external dependency behind an interface, plus a working
 * mock for each. One folder per concern.
 *
 * packages/core may import the *interfaces* from here and must never import a
 * concrete implementation. Composition happens in apps/*, never in core.
 */

export * as audio from './audio/index'
export * as telephony from './telephony/index'
export * as speech from './speech/index'
export * as llm from './llm/index'
export * as notify from './notify/index'
export * as billing from './billing/index'
export * as storage from './storage/index'
