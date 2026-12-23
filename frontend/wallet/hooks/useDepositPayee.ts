import { useCallback, useEffect, useState } from 'react'

import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { payeeOn, type Payee } from '@/lib/depositPayee'
import type { VeilNetworkName } from '@/lib/network'

/**
 * Whether the wallet at `contract` can be paid on `network`, and `reading` until
 * that is known. Always `ready` on testnet, where nothing is asked.
 */
export function useDepositPayee(network: VeilNetworkName, contract: string | null): { is: Payee | 'reading'; again: () => void } {
  // Kept with what it is about, so that one wallet's answer is never used for another.
  const [read, setRead] = useState<{ of: string; is: Payee } | null>(null)
  const [asked, setAsked] = useState(0)
  const of = `${network} ${contract}`
  const looks = DEPOSIT_NETWORKS[network].realMoney && contract !== null

  useEffect(() => {
    if (!looks) return
    const stop = new AbortController()
    void payeeOn(network, contract, stop.signal).then((is) => {
      if (!stop.signal.aborted) setRead({ of, is })
    })
    return () => stop.abort()
  }, [looks, network, contract, of, asked])

  const again = useCallback(() => {
    setRead(null)
    setAsked((times) => times + 1)
  }, [])
  return { is: !DEPOSIT_NETWORKS[network].realMoney ? 'ready' : read?.of === of ? read.is : 'reading', again }
}
