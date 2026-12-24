import { useCallback, useEffect, useRef, useState } from 'react'

import { fillTestAccount, isEmptyTestAccount } from '@/lib/testMoney'

export interface TestMoney {
  /** It is still being asked whether the account is there. */
  checking: boolean
  /** The spending account is known not to be on testnet: nothing can be tried with it yet. */
  empty: boolean
  filling: boolean
  fill: () => void
}

/**
 * Test money for a wallet that opened without it, because Friendbot was slow
 * or down while it was made. A page asks for it once by itself as it opens, and
 * components/defi/EmptyTestWallet.tsx says so, with a button to ask again.
 * Never anything on mainnet, or without an address.
 */
export function useTestMoney(owner: string | null | undefined, onFilled?: () => void): TestMoney {
  const [state, setState] = useState<'checking' | 'fine' | 'filling' | 'empty'>('checking')
  const filled = useRef(onFilled)
  filled.current = onFilled

  const fill = useCallback(async () => {
    if (!owner) return
    setState('filling')
    await fillTestAccount(owner)
    const empty = await isEmptyTestAccount(owner)
    setState(empty ? 'empty' : 'fine')
    if (!empty) filled.current?.()
  }, [owner])

  useEffect(() => {
    if (!owner) return
    let here = true
    void isEmptyTestAccount(owner).then((empty) => {
      if (!here) return
      if (empty) void fill()
      else setState('fine')
    })
    return () => { here = false }
  }, [owner, fill])

  return {
    checking: Boolean(owner) && state === 'checking',
    empty: state === 'filling' || state === 'empty',
    filling: state === 'filling',
    fill: () => void fill(),
  }
}
