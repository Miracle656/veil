'use client'

/**
 * What differs by network, on a page the server renders once for both. The
 * server cannot know which network the wallet is on, so it writes neither, and
 * the browser fills in its own. Writing the wrong one would make React throw
 * the page away and build it again, and the wallet's theme, sidebar and mode,
 * kept on <html>, would go with it.
 */
import { useSyncExternalStore, type ReactNode } from 'react'

import { getNetworkName, type VeilNetworkName } from '@/lib/network'

const never = () => () => {}

/** The wallet's network, or null on the server and until the browser has taken the page over. */
export function useWalletNetwork(): VeilNetworkName | null {
  return useSyncExternalStore<VeilNetworkName | null>(never, getNetworkName, () => null)
}

/** Words for each network. */
export function OnNetwork({ testnet, mainnet }: { testnet: ReactNode; mainnet: ReactNode }) {
  const network = useWalletNetwork()
  if (network === null) return null
  return <>{network === 'mainnet' ? mainnet : testnet}</>
}
