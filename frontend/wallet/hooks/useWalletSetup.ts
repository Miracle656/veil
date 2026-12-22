import { useEffect, useState } from 'react'

import { getNetworkName } from '@/lib/network'
import { getWalletSetup } from '@/lib/walletDeployment'
import type { WalletSetup } from '@/lib/walletSetup'

/**
 * How the wallet at `address` is set up on mainnet (lib/walletSetup.ts), and
 * `reading` until it has been read. On testnet nothing is read: every wallet is
 * taken to be one this website can sign for.
 */
export function useWalletSetup(address: string | null): WalletSetup | 'reading' {
  const mainnet = getNetworkName() === 'mainnet'
  // Kept with the address it is about, so that one wallet's answer is never used for another.
  const [read, setRead] = useState<{ address: string; setup: WalletSetup } | null>(null)

  useEffect(() => {
    if (!address || !mainnet) return
    let active = true
    void getWalletSetup(address).then((setup) => {
      if (active) setRead({ address, setup })
    })
    return () => { active = false }
  }, [address, mainnet])

  if (!mainnet) return 'this-website'
  return address && read?.address === address ? read.setup : 'reading'
}
