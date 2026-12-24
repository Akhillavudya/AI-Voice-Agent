/**
 * Zod → JSON Schema, the shape the model actually sees.
 *
 * The converter exists because the tool schemas must have exactly one definition. If the
 * model-facing schema were hand-written next to the Zod one, the two would drift, and the
 * failure mode of that drift is a model that sends arguments the executor rejects for
 * reasons the model has no way to see.
 */

import { describe, expect, it } from 'vitest'
import { toJsonSchema } from '../src/schemas/json-schema'
import { TOOL_NAMES } from '../src/schemas/tools'
import { findTool, toolDefinitions } from '../src/tools/registry'
import { z } from 'zod'

describe('toJsonSchema', () => {
  it('converts an object with required and optional fields', () => {
    const schema = toJsonSchema(
      z.object({ service_id: z.string(), note: z.string().optional() }).strict(),
    )
    expect(schema).toMatchObject({
      type: 'object',
      properties: { service_id: { type: 'string' }, note: { type: 'string' } },
      required: ['service_id'],
      additionalProperties: false,
    })
  })

  it('carries enums, literals and descriptions through', () => {
    const schema = toJsonSchema(
      z.object({
        part_of_day: z.enum(['morning', 'evening']),
        confirmed_by_caller: z.literal(true).describe('an explicit yes'),
      }),
    )
    expect(schema).toMatchObject({
      properties: {
        part_of_day: { type: 'string', enum: ['morning', 'evening'] },
        confirmed_by_caller: { const: true, description: 'an explicit yes' },
      },
    })
  })

  it('treats a defaulted field as optional for the model', () => {
    const schema = toJsonSchema(z.object({ limit: z.number().int().default(5) }))
    expect(schema.required ?? []).not.toContain('limit')
  })

  it('refuses a node it cannot represent rather than emitting a lie', () => {
    expect(() => toJsonSchema(z.object({ when: z.date() }))).toThrow()
  })
})

describe('the tool definitions handed to the model', () => {
  it('produces a schema for every tool', () => {
    const definitions = toolDefinitions()
    expect(definitions.map((definition) => definition.name).sort()).toEqual([...TOOL_NAMES].sort())
    for (const definition of definitions) {
      expect(definition.parameters.type).toBe('object')
      expect(definition.description.length).toBeGreaterThan(20)
    }
  })

  it('never exposes business_id in any tool', () => {
    for (const definition of toolDefinitions()) {
      expect(Object.keys(definition.parameters.properties ?? {})).not.toContain('business_id')
      expect(JSON.stringify(definition.parameters)).not.toContain('business_id')
    }
  })

  it('omits tools the business has switched off', () => {
    const names = toolDefinitions({ disabled: ['book_appointment'] }).map(
      (definition) => definition.name,
    )
    expect(names).not.toContain('book_appointment')
    expect(names).toContain('check_availability')
  })

  it('marks exactly the writes as confirming', () => {
    const confirming = TOOL_NAMES.filter((name) => findTool(name)?.requiresConfirmation === true)
    expect([...confirming].sort()).toEqual([
      'book_appointment',
      'cancel_appointment',
      'reschedule_appointment',
    ])
  })
})
