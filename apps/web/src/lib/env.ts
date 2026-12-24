/**
 * The narrow slice of the environment the web app renders with.
 *
 * `getEnv()` throws on an invalid environment, which is correct for a server that is
 * about to accept phone calls and wrong for a marketing page that only wants to know
 * whether to show the mock-call link. This wrapper never throws: it returns the
 * documented defaults so a page still renders, and the loud version stays where it
 * belongs — `assertEnv()` at the entrypoint.
 */

import { getEnv, type Env } from '@nova/config'

export interface WebEnv {
  readonly appUrl: string
  readonly voicePublicUrl: string
  readonly isMock: boolean
  readonly providers: Env['providers'] | null
  readonly emailFrom: string
}

const FALLBACK: WebEnv = {
  appUrl: 'http://localhost:3000',
  voicePublicUrl: 'http://localhost:3001',
  isMock: true,
  providers: null,
  emailFrom: 'Nova Reception <hello@localhost>',
}

let cache: WebEnv | undefined

export function webEnv(): WebEnv {
  if (cache !== undefined) return cache
  try {
    const env = getEnv()
    cache = {
      appUrl: env.APP_URL,
      voicePublicUrl: env.VOICE_PUBLIC_URL,
      isMock: env.isMock,
      providers: env.providers,
      emailFrom: env.EMAIL_FROM,
    }
  } catch {
    cache = FALLBACK
  }
  return cache
}
