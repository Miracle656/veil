/**
 * A pay link (/pay/W…): a public page for somebody who was asked for a payment.
 * They need no wallet and no passkey, so it stands outside the menu.
 *
 * Anybody can write such a link. This only hands it on as text: PayScreen puts
 * it through readPayLink, and nothing else reads it. The title and the words for
 * a chat's preview take nothing from it, or they would read as Veil's own words.
 */
import type { Metadata } from 'next'

import { PayScreen } from '@/components/deposit/pay/PayScreen'
import { DEPOSITS_ON_MAINNET } from '@/lib/depositsOpen'

const title = `A payment request on ${DEPOSITS_ON_MAINNET ? 'Stellar' : 'Stellar’s test network'} | Veil`
const description = 'See what is asked for and whether it was paid, and pay it. It goes straight to the wallet of the person who sent you this link. You need no account here.'
const image = { url: '/og-passkey.png', width: 1200, height: 630, alt: 'Veil, a passkey smart wallet on Stellar.' }

export const metadata: Metadata = {
  title,
  description,
  // One person's request for money: not for a search engine.
  robots: { index: false, follow: false },
  openGraph: { title, description, type: 'website', siteName: 'Veil', images: [image] },
  twitter: { card: 'summary_large_image', title, description, images: [image.url] },
}

export default async function PayPage({ params, searchParams }: {
  params: Promise<{ address: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(await searchParams)) {
    // What was said twice stays twice, for readPayLink to refuse.
    for (const one of [value ?? []].flat()) query.append(name, one)
  }
  return <PayScreen address={(await params).address} query={query.toString()} />
}
