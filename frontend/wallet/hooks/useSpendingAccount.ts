import { useCallback, useEffect, useState } from 'react'

import { ensureFeePayer, peekFeePayerAddress, peekFeePayerKeypair } from '@/lib/feePayer'
import type { VeilNetworkName } from '@/lib/network'
import { readCanTake, type CanTake } from '@/lib/spendingReady'

export interface SpendingAccount {
  /** Its address (G…), as far as this browser knows it. Undefined until it has been looked for. */
  address: string | null | undefined
  /** This browser has the key of `address` now. Without it an address on it could be one that nobody here can spend from. */
  hasKey: boolean
  /** Gets the key with the passkey. False when it did not come. */
  open: () => Promise<boolean>
  /** What it can take, 'reading', or 'unknown' when Stellar did not say. */
  takes: CanTake | 'reading' | 'unknown'
  /** Reads that again. */
  again: () => void
}

const now = () => {
  const key = peekFeePayerKeypair()?.publicKey() ?? null
  return { address: key ?? peekFeePayerAddress(), hasKey: key !== null }
}

/** The spending account of this browser, and what it can take on `network`. */
export function useSpendingAccount(network: VeilNetworkName | null): SpendingAccount {
  const [here, setHere] = useState<{ address: string | null | undefined; hasKey: boolean }>({ address: undefined, hasKey: false })
  // Kept with the account it is about, so that one's answer is never used for another.
  const [read, setRead] = useState<{ of: string; takes: CanTake | 'unknown' } | null>(null)
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    let active = true
    // As Home does it: without a tap no passkey is asked for, and no key is made.
    if (peekFeePayerAddress()) setHere(now())
    void ensureFeePayer(undefined, { passive: true }).catch(() => null).then(() => { if (active) setHere(now()) })
    return () => { active = false }
  }, [])

  const { address, hasKey } = here
  const of = `${network} ${address}`
  useEffect(() => {
    if (!network || !address) return
    const stop = new AbortController()
    void readCanTake(network, address, stop.signal).then(
      (takes) => { if (!stop.signal.aborted) setRead({ of, takes }) },
      () => { if (!stop.signal.aborted) setRead({ of, takes: 'unknown' }) },
    )
    return () => stop.abort()
  }, [network, address, of, asked])

  const open = useCallback(async () => {
    const key = await ensureFeePayer().catch(() => null)
    setHere(now())
    return key !== null
  }, [])
  const again = useCallback(() => {
    setRead(null)
    setAsked((times) => times + 1)
  }, [])
  return { address, hasKey, open, takes: read?.of === of ? read.takes : 'reading', again }
}
