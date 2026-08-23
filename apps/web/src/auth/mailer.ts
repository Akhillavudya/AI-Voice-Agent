/**
 * Auth email delivery — the smallest thing that keeps mock mode honest.
 *
 * Phase 1 has no notify provider yet (`packages/providers/notify` is an interface and
 * nothing else until Phase 6). Rather than pretend, this prints the link to the server
 * log, which is what makes `PROVIDER_MODE=mock` + `pnpm dev` a complete signup flow with
 * zero API keys: the developer copies the link out of the terminal.
 *
 * When the notify provider lands, the two call sites move to it and this file goes away.
 */

export type AuthEmailKind = 'verify-email' | 'reset-password'

const SUBJECTS: Record<AuthEmailKind, string> = {
  'verify-email': 'Confirm your email address',
  'reset-password': 'Reset your password',
}

export async function sendAuthEmail(
  kind: AuthEmailKind,
  email: string,
  link: string,
): Promise<void> {
  // console.warn, not console.info: this *is* a warning — an email that should have been
  // delivered was not. It also has to be readable in a terminal that is otherwise showing
  // Next's request log, so it is deliberately not the structured app logger.
  console.warn(
    `\n  [auth] ${SUBJECTS[kind]}\n  to:   ${email}\n  link: ${link}\n` +
      '  (PROVIDER_MODE=mock — no email was sent. Open the link above.)\n',
  )
  return Promise.resolve()
}
