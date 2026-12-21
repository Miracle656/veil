import type { Metadata } from 'next'
import { banner, socialMetadata } from '@/lib/metadata'

/**
 * Metadata for /products/wraith.
 *
 * The page is a client component (it animates), and client components cannot
 * export metadata, so it lives in this server layout instead. Before this, every
 * product page inherited the homepage's title and description, and search
 * engines saw five copies of one page.
 */
const PATH = '/products/wraith'
const TITLE = 'Wraith: the transfer history Horizon cannot see'
const DESCRIPTION =
  'Wraith indexes the contract-token transfers that Horizon leaves out, so an app can show an address everything it sent and received. Open source.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  ...socialMetadata({
    title: TITLE,
    description: DESCRIPTION,
    path: PATH, image: banner('wraith', TITLE),
  }),
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
