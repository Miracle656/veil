/** A money link of the older kind, /claim/<balance>?network=…#s=…. No more are made, and the screen is that of app/m. */
import type { Metadata } from 'next'

import { ClaimScreen } from '@/components/claim/ClaimScreen'
import { previewOf } from '@/components/claim/preview'

export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  return previewOf((await searchParams).network === 'testnet' ? 'testnet' : 'mainnet')
}

export default function OlderMoneyLinkPage() {
  return <ClaimScreen />
}
