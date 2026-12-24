import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { isV2TestOffered } from '@/lib/v2/config'
import { V2Test } from './V2Test'

export const metadata: Metadata = {
  title: 'Quantum-ready wallet test',
  robots: { index: false, follow: false },
}

// Decided per request, so the page can be switched on for a deployment with
// NEXT_PUBLIC_V2_TEST and is a plain 404 everywhere else.
export const dynamic = 'force-dynamic'

export default function V2TestPage() {
  if (!isV2TestOffered()) notFound()
  return <V2Test />
}
