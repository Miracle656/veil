import { useCallback, useEffect, useState } from 'react'

import { getWalletSetup } from '@/lib/walletDeployment'
import type { WalletSetup } from '@/lib/walletSetup'

/** How long until a wallet that could not be read is looked for again: more each time, up to the last. */
const AGAIN_MS = [4_000, 8_000, 16_000, 30_000]

/**
 * How the wallet at `address` is set up on this network (lib/walletSetup.ts),
 * and `reading` until it has been read. When Stellar does not answer it is asked
 * again by itself, and at a press. The last answer stands until there is another.
 */
export function useReadWalletSetup(address: string | null): { setup: WalletSetup | 'reading'; again: () => void } {
  const [asked, setAsked] = useState(0)
  // Kept with the address it is about, so that one wallet's answer is never used for another.
  const [read, setRead] = useState<{ address: string; setup: WalletSetup } | null>(null)

  useEffect(() => {
    if (!address) return
    let active = true
    void getWalletSetup(address).then((setup) => {
      if (active) setRead({ address, setup })
    })
    return () => { active = false }
  }, [address, asked])

  const again = useCallback(() => setAsked((times) => times + 1), [])
  // `read` and not what it says: a second "unknown" is to be asked about again too.
  useEffect(() => {
    if (read?.setup !== 'unknown') return
    const timer = setTimeout(again, AGAIN_MS[Math.min(asked, AGAIN_MS.length - 1)])
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, again])

  return { setup: address && read?.address === address ? read.setup : 'reading', again }
}

export const useWalletSetup = (address: string | null): WalletSetup | 'reading' => useReadWalletSetup(address).setup
