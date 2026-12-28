import { useCallback, useEffect, useState } from 'react'

import type { AskedFor } from '@/lib/depositAddresses'
import { looksUpPayee, payeeOn, type Payee } from '@/lib/depositPayee'
import type { VeilNetworkName } from '@/lib/network'

/**
 * Whether what an address stands on, a wallet's contract or a spending account,
 * can be paid on `network`, and `reading` until that is known. Always `ready` for
 * a contract on testnet, where nothing is asked.
 */
export function useDepositPayee(network: VeilNetworkName, contract: string | null, asked?: AskedFor): { is: Payee | 'reading'; again: () => void } {
  // Kept with what it is about, so that one wallet's answer is never used for another.
  const [read, setRead] = useState<{ of: string; is: Payee } | null>(null)
  const [times, setTimes] = useState(0)
  const asset = asked?.asset ?? null
  const amount = asked?.amount ?? null
  const of = `${network} ${contract} ${asset} ${amount}`
  const looks = contract !== null && looksUpPayee(network, contract)

  useEffect(() => {
    if (!looks) return
    const stop = new AbortController()
    void payeeOn(network, contract, stop.signal, { asset, amount }).then((is) => {
      if (!stop.signal.aborted) setRead({ of, is })
    })
    return () => stop.abort()
  }, [looks, network, contract, asset, amount, of, times])

  const again = useCallback(() => {
    setRead(null)
    setTimes((before) => before + 1)
  }, [])
  // With no address there is nothing to look up. On mainnet that is not "ready", as nothing was found to be.
  return { is: contract !== null && !looks ? 'ready' : contract === null && !looksUpPayee(network, '') ? 'ready' : read?.of === of ? read.is : 'reading', again }
}
