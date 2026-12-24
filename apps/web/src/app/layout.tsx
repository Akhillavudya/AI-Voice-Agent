import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import '@nova/ui/styles.css'
import './globals.css'

export const metadata: Metadata = {
  metadataBase: new URL(process.env['APP_URL'] ?? 'http://localhost:3000'),
  title: {
    default: 'Nova Reception — the AI receptionist that answers every call',
    template: '%s · Nova Reception',
  },
  description:
    'Nova answers your business phone, books appointments against your real diary, captures leads, and hands the call to a person when it should. Built for Indian small businesses.',
  openGraph: {
    type: 'website',
    siteName: 'Nova Reception',
    locale: 'en_IN',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // The landing is dark and the dashboard is light; the browser chrome should follow
  // whichever one is on screen rather than picking a side.
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0c1020' },
    { media: '(prefers-color-scheme: light)', color: '#f6f6f8' },
  ],
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body>{children}</body>
    </html>
  )
}
