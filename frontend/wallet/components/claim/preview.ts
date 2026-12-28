/**
 * The head of a money link's page: its title, and what a chat shows under the link.
 * The servers of WhatsApp, Telegram and iMessage read the page without running it,
 * and an inner browser takes its title from here too.
 *
 * What stands after the # never comes to the server, so it knows only which money
 * it is, and says no more: no sum, and nothing of the link. There is no og:url and no
 * canonical address either. Some apps pass that on in place of the link, and
 * it has no code in it.
 */
import type { Metadata } from 'next'

import type { VeilNetworkName } from '@/lib/network'

export function previewOf(network: VeilNetworkName): Metadata {
  const test = network === 'testnet'
  const title = test ? 'Test money for you | Veil' : 'Money for you | Veil'
  const description = test ? 'It has no value. It is for trying Veil.' : 'Open it to take it. You need no wallet yet.'
  // Its whole address, a PNG under 300 kB: more than that, and WhatsApp shows none.
  const image = {
    url: `https://app.useveilapp.xyz/${test ? 'og-test-money' : 'og-money'}.png`,
    type: 'image/png', width: 1200, height: 630,
    alt: test ? 'Test money for you, from Veil.' : 'Money for you, from Veil.',
  }
  return {
    title,
    description,
    // For one person, and not for a search engine.
    robots: { index: false, follow: false },
    // Where somebody goes from here is not told which link they came from.
    referrer: 'no-referrer',
    openGraph: { title, description, type: 'website', siteName: 'Veil', images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
  }
}
