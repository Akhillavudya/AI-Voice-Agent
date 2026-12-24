/**
 * The auth screens sit on the light theme, not the dark landing: a sign-in form is a
 * piece of the application, and it should look like the dashboard it opens onto. The
 * `auth` class is what scopes `globals.css`.
 */

import type { ReactNode } from 'react'

export default function AuthLayout({ children }: { children: ReactNode }) {
  return <div className="theme-light auth">{children}</div>
}
