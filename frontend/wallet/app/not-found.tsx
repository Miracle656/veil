import type { Metadata } from 'next'

import { NotFoundScreen } from '@/components/NotFoundScreen'

export const metadata: Metadata = { title: 'Nothing here | Veil', robots: { index: false, follow: false } }

/** An address of this website that has no page. */
export default function NotFound() {
  return <NotFoundScreen />
}
