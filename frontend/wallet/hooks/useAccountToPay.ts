import { useCallback, useEffect, useState } from 'react'

import type { VeilNetworkName } from '@/lib/network'
import { accountToPay, type AccountToPay } from '@/lib/spendingPayment'

/** What Stellar says of the account an address pays, and 'reading' until it has. `account` is null for an address that pays none. */
export function useAccountToPay(network: VeilNetworkName, account: string | null): { is: AccountToPay | 'reading' | null; again: () => void } {
  // Kept with what it is about, so that one account's answer is never used for another.
  const [read, setRead] = useState<{ of: string; is: AccountToPay } | null>(null)
  const [asked, setAsked] = useState(0)
  const of = `${network} ${account}`

  useEffect(() => {
    if (account === null) return
    let wanted = true
    void accountToPay(network, account).then((is) => { if (wanted) setRead({ of, is }) })
    return () => { wanted = false }
  }, [network, account, of, asked])

  const again = useCallback(() => {
    setRead(null)
    setAsked((times) => times + 1)
  }, [])
  return { is: account === null ? null : read?.of === of ? read.is : 'reading', again }
}
