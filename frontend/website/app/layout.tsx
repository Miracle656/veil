import { SITE_NAME, SITE_URL } from '@/lib/site'
import type { Metadata } from 'next'
import { socialMetadata } from '@/lib/metadata'
import { Lora, Inter, Inconsolata, Anton } from 'next/font/google'
import './globals.css'

// These used to come from an @import at the top of globals.css. That works in
// dev but the production CSS bundle drops it, so the deployed site rendered
// every face in a fallback — Lora fell back to Georgia, which is why headings
// looked wide and heavy. next/font self-hosts the files and emits real
// @font-face rules into the build, so there is nothing left to strip.
const lora = Lora({
  subsets: ['latin'],
  style: ['normal', 'italic'],
  display: 'swap',
  variable: '--font-lora',
})
const inter = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-inter' })
const inconsolata = Inconsolata({ subsets: ['latin'], display: 'swap', variable: '--font-inconsolata' })
// Anton ships a single weight and is not a variable font, so it needs one named.
const anton = Anton({ weight: '400', subsets: ['latin'], display: 'swap', variable: '--font-anton' })

const fontVars = [lora.variable, inter.variable, inconsolata.variable, anton.variable].join(' ')

export const metadata: Metadata = {
  // Never the deployment URL — see lib/site.ts for what that cost.
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: 'Veil: a dollar wallet that spends in your currency',
  description:
    'Keep your balance in digital dollars and read it in your own currency. Approve every payment with your face or fingerprint. No seed phrase, no network fee. Live on Stellar.',
  keywords: ['Stellar', 'Soroban', 'WebAuthn', 'passkey', 'smart wallet', 'crypto', 'biometric'],
  ...socialMetadata({
    title: 'Veil: a dollar wallet that spends in your currency',
    description: 'Hold digital dollars, read them in your own currency, and approve every payment with your face or fingerprint.',
    path: '/',
  }),
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVars}>
      <body>{children}</body>
    </html>
  )
}
