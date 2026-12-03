import type { Metadata } from 'next'
import { banner, socialMetadata } from '@/lib/metadata'
import { WalletAppJsonLd } from '@/components/JsonLd'

/**
 * Metadata for /products/wallet.
 *
 * The page is a client component (it animates), and client components cannot
 * export metadata, so it lives in this server layout instead. Before this, every
 * product page inherited the homepage's title and description, and search
 * engines saw five copies of one page.
 */
const PATH = '/products/wallet'
const TITLE = 'Veil Wallet: a wallet you open with your fingerprint'
const DESCRIPTION =
  'A smart wallet on Stellar with no seed phrase. Your face or fingerprint signs every payment with a passkey, and your wallet checks it on Stellar. On the web and Android.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: PATH },
  ...socialMetadata({
    title: TITLE,
    description: DESCRIPTION,
    path: PATH, image: banner('wallet', TITLE),
  }),
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <WalletAppJsonLd />
      {children}
    </>
  )
}
