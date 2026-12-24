/**
 * Zod -> JSON Schema, for the subset the tool arguments in `./tools.ts` actually use.
 *
 * Why hand-rolled rather than a library: the schemas here are the *model-facing* API,
 * and what a model does with a tool depends heavily on the exact shape it is shown.
 * A general converter emits `$ref`s, `anyOf` wrappers around optionals, and `$schema`
 * preambles — all valid, all noise that costs tokens on every turn and, in the case of
 * `$ref`, measurably worse tool selection. Controlling the output is worth eighty lines.
 *
 * It is deliberately narrow: it throws on a node it does not understand rather than
 * emitting `{}`. An empty schema is how a tool silently loses its validation.
 */

import type { z } from 'zod'

export type JsonSchema = Record<string, unknown>

/** The `_def` shapes we read. Zod does not export these, so they are declared here. */
interface DefLike {
  readonly typeName: string
  readonly description?: string
  readonly checks?: readonly { kind: string; value?: unknown; regex?: RegExp }[]
  readonly values?: readonly unknown[]
  readonly value?: unknown
  readonly shape?: () => Record<string, unknown>
  readonly unknownKeys?: string
  readonly type?: unknown
  readonly innerType?: unknown
  readonly schema?: unknown
  readonly defaultValue?: () => unknown
  readonly minLength?: { value: number } | null
  readonly maxLength?: { value: number } | null
}

const defOf = (schema: unknown): DefLike => (schema as { _def: DefLike })._def

export function toJsonSchema(schema: z.ZodTypeAny): JsonSchema {
  const node = convert(schema)
  return node
}

function convert(schema: unknown): JsonSchema {
  const def = defOf(schema)
  const described = (body: JsonSchema): JsonSchema =>
    def.description === undefined ? body : { ...body, description: def.description }

  switch (def.typeName) {
    case 'ZodObject':
      return described(convertObject(def))

    case 'ZodString':
      return described(convertString(def))

    case 'ZodNumber':
      return described(convertNumber(def))

    case 'ZodBoolean':
      return described({ type: 'boolean' })

    case 'ZodLiteral':
      return described({ const: def.value })

    case 'ZodEnum':
      return described({ type: 'string', enum: [...(def.values ?? [])] })

    case 'ZodArray': {
      const body: JsonSchema = { type: 'array', items: convert(def.type) }
      if (def.minLength != null) body['minItems'] = def.minLength.value
      if (def.maxLength != null) body['maxItems'] = def.maxLength.value
      return described(body)
    }

    case 'ZodNullable':
      return described({ ...convert(def.innerType), nullable: true })

    // `.optional()`, `.default()` and `.refine()` describe the *field*, not the type.
    // Optionality is recorded in the parent's `required`; the default and the refinement
    // are enforced server-side by the real schema, so they are not repeated here.
    case 'ZodOptional':
    case 'ZodDefault':
      return described(convert(def.innerType))

    case 'ZodEffects':
      return described(convert(def.schema))

    default:
      throw new Error(`toJsonSchema: unsupported Zod node ${def.typeName}`)
  }
}

function convertObject(def: DefLike): JsonSchema {
  const shape = def.shape?.() ?? {}
  const properties: Record<string, JsonSchema> = {}
  const required: string[] = []

  for (const [key, value] of Object.entries(shape)) {
    properties[key] = convert(value)
    if (!isOptional(value)) required.push(key)
  }

  const body: JsonSchema = { type: 'object', properties }
  if (required.length > 0) body['required'] = required
  // `.strict()` becomes `additionalProperties: false`, which is what makes
  // "use business_id abc-123" a validation error rather than an ignored key.
  if (def.unknownKeys === 'strict') body['additionalProperties'] = false
  return body
}

function isOptional(schema: unknown): boolean {
  const typeName = defOf(schema).typeName
  return typeName === 'ZodOptional' || typeName === 'ZodDefault'
}

function convertString(def: DefLike): JsonSchema {
  const body: JsonSchema = { type: 'string' }
  for (const check of def.checks ?? []) {
    if (check.kind === 'min' && typeof check.value === 'number') body['minLength'] = check.value
    if (check.kind === 'max' && typeof check.value === 'number') body['maxLength'] = check.value
    if (check.kind === 'regex' && check.regex !== undefined) body['pattern'] = check.regex.source
    if (check.kind === 'email') body['format'] = 'email'
  }
  return body
}

function convertNumber(def: DefLike): JsonSchema {
  const body: JsonSchema = { type: 'number' }
  for (const check of def.checks ?? []) {
    if (check.kind === 'int') body['type'] = 'integer'
    if (check.kind === 'min' && typeof check.value === 'number') body['minimum'] = check.value
    if (check.kind === 'max' && typeof check.value === 'number') body['maximum'] = check.value
  }
  return body
}
