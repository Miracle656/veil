import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { isV2TestOffered } from '@/lib/v2/config'
import { AgentLimits } from './AgentLimits'

export const metadata: Metadata = {
  title: 'Agent limits',
  robots: { index: false, follow: false },
}

// Offered where /v2-test is, because it runs on the same test wallet: always
// in development, and in a production build only with NEXT_PUBLIC_V2_TEST.
export const dynamic = 'force-dynamic'

export default function AgentLimitsPage() {
  if (!isV2TestOffered()) notFound()
  return <AgentLimits />
}
