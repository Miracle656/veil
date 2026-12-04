import type { Metadata } from 'next'
import { socialMetadata } from '@/lib/metadata'
import { WRAPPED_YEAR } from '@/lib/wrapped/types'
import { WrappedApp } from '@/components/wrapped/WrappedApp'
import './wrapped.css'

const title = `Stellar Wrapped ${WRAPPED_YEAR} by Veil`
const description = `Paste a Stellar address and get your ${WRAPPED_YEAR} told back to you: what you moved, who you paid, which anchors you used, and your Stellar personality.`

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/wrapped' },
  ...socialMetadata({
    title,
    description,
    path: '/wrapped',
    image: { url: '/og-wrapped.png', width: 1200, height: 630, alt: `Stellar Wrapped ${WRAPPED_YEAR} by Veil: your year on Stellar, told back to you.` },
  }),
}

/**
 * A static page. Everything it shows is read in the visitor's browser, straight
 * from the public Stellar network, so no address ever reaches this server.
 */
export default function WrappedPage() {
  return <WrappedApp />
}
