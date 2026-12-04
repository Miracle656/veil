import type { Metadata } from 'next'
import { banner, socialMetadata } from '@/lib/metadata'

/**
 * Metadata for /products/lens.
 *
 * The page is a client component (it animates), and client components cannot
 * export metadata, so it lives in this server layout instead. Before this, every
 * product page inherited the homepage's title and description, and search
 * engines saw five copies of one page.
 */
const PATH = '/products/lens'
const TITLE = 'Lens: live prices for every pair on Stellar'
const DESCRIPTION =
  'Lens reads Stellar exchange trades and liquidity pools and turns them into one price, a price history and the best swap route. Open source, with REST and GraphQL.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  ...socialMetadata({
    title: TITLE,
    description: DESCRIPTION,
    path: PATH, image: banner('lens', TITLE),
  }),
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
