/**
 * The compliance rules the UI has to know about, kept in one file so they cannot drift
 * from the database constraints that actually enforce them.
 *
 * The disclosure list is the *same* list as the `ai_configs_greeting_contains_disclosure`
 * CHECK in `20260823000100_tenancy_and_constraints`. If you add a phrase here, add it
 * there — the constraint is the floor and this is only the courtesy that stops an owner
 * submitting into a database error they cannot interpret.
 *
 * A regex over /\bAI\b/ alone would be too weak: "Air Conditioning Services" passes it.
 * Whole phrases only.
 */

export const DISCLOSURE_PHRASES = [
  'AI assistant',
  'AI receptionist',
  'automated assistant',
  'virtual assistant',
  'AI सहायक',
  'एआई असिस्टेंट',
  'वर्चुअल असिस्टेंट',
  'स्वचालित सहायक',
] as const

/** COMPLIANCE.md 2: the caller must be told in the first utterance. */
export function hasDisclosure(greeting: string): boolean {
  const lowered = greeting.toLowerCase()
  return DISCLOSURE_PHRASES.some((phrase) => lowered.includes(phrase.toLowerCase()))
}

export const DISCLOSURE_HELP =
  'The greeting has to tell the caller they are speaking to an AI. Include one of: ' +
  DISCLOSURE_PHRASES.slice(0, 4).map((phrase) => `“${phrase}”`).join(', ') +
  '. This is a DPDP requirement and the database refuses a greeting without it.'

/**
 * Retention floors. An owner can shorten retention but not below these, because a
 * business that keeps nothing cannot answer a dispute and cannot honour an access
 * request it has already destroyed the answer to.
 */
export const RETENTION = {
  transcriptMinDays: 7,
  transcriptMaxDays: 730,
  transcriptDefaultDays: 180,
  recordingMinDays: 7,
  recordingMaxDays: 365,
  recordingDefaultDays: 90,
} as const

export const CONSENT_TYPE_LABELS: Record<string, string> = {
  ai_disclosure: 'Told it was an AI',
  recording: 'Recording',
  data_processing: 'Data processing',
  marketing: 'Marketing',
}

export const CONSENT_METHOD_LABELS: Record<string, string> = {
  voice_ivr: 'Keypad on a call',
  voice_verbal: 'Said so on a call',
  web_form: 'Web form',
  dashboard: 'Entered by your team',
  api: 'API',
  implied_inbound: 'Implied by calling in',
}
