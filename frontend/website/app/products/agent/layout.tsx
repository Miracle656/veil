import type { Metadata } from 'next'
import { banner, socialMetadata } from '@/lib/metadata'

/**
 * Metadata for /products/agent.
 *
 * The page is a client component (it animates), and client components cannot
 * export metadata, so it lives in this server layout instead. Before this, every
 * product page inherited the homepage's title and description, and search
 * engines saw five copies of one page.
 */
const PATH = '/products/agent'
const TITLE = 'Veil Agent: an assistant that asks before it spends'
const DESCRIPTION =
  'An assistant inside the Veil wallet. Ask in plain words to check prices, read your history and prepare swaps and payments. Nothing moves until you approve it with your passkey.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  ...socialMetadata({
    title: TITLE,
    description: DESCRIPTION,
    path: PATH, image: banner('agent', TITLE),
  }),
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
