import type { Metadata } from 'next'
import { banner, socialMetadata } from '@/lib/metadata'

/**
 * Metadata for /products.
 *
 * The page is a client component (it animates), and client components cannot
 * export metadata, so it lives in this server layout instead. Before this, every
 * product page inherited the homepage's title and description, and search
 * engines saw five copies of one page.
 */
const PATH = '/products'
const TITLE = 'Veil products: the wallet, the assistant, Lens and Wraith'
const DESCRIPTION =
  'Veil is four pieces on Stellar: a passkey wallet with no seed phrase, an assistant that asks before it spends, the Lens price feed and the Wraith transfer indexer.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  ...socialMetadata({
    title: TITLE,
    description: DESCRIPTION,
    path: PATH, image: banner('products', TITLE),
  }),
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
