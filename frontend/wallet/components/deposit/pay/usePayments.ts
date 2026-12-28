'use client'

/**
 * What came in to the address of a pay link, read from the network again and
 * again while somebody looks at the page. Not while it is hidden, and after a
 * while not until it is asked: a tab that was forgotten need not go on asking.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'

import type { PayRequest } from '@/lib/depositAddresses'
import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { cameInFor, watchDeposits, type CameIn, type MuxedDeposit } from '@/lib/muxedDeposits'

/** How long it looks before it waits to be asked. */
export const LOOK_FOR_MS = 15 * 60_000

const onVisibility = (changed: () => void) => {
  document.addEventListener('visibilitychange', changed)
  return () => document.removeEventListener('visibilitychange', changed)
}

interface Known {
  deposits: MuxedDeposit[]
  /** The network was read to its end at least once, so "nothing came in" is known and not guessed. */
  checked: boolean
  /** The last look got no answer, or not all of it. */
  trouble: boolean
  /** The network no longer has the first payments that could have been made. */
  forgotten: boolean
}

export interface Payments extends Omit<Known, 'deposits'> {
  cameIn: CameIn
  /** It has looked for a while without knowing whether it was paid, where that can take minutes (waitToKnowMs in lib/depositNetworks.ts). */
  late: boolean
  /** It stopped looking, and `look` starts it again. */
  resting: boolean
  /** Looks now, and goes on for a while. */
  look: () => void
}

export function usePayments(request: PayRequest): Payments {
  const { network, contract, fromLedger, id, asset, amount } = request
  const [known, setKnown] = useState<Known>({ deposits: [], checked: false, trouble: false, forgotten: false })
  const [resting, setResting] = useState(false)
  const [waited, setWaited] = useState(false)
  const [asked, setAsked] = useState(0)
  const seen = useSyncExternalStore(onVisibility, () => document.visibilityState !== 'hidden', () => false)
  const looking = seen && !resting

  useEffect(() => {
    if (!looking) return
    const stop = new AbortController()
    let found = 0
    void watchDeposits({ network, contract, firstLedger: fromLedger, signal: stop.signal, everyMs: DEPOSIT_NETWORKS[network].payerLooksMs }, (now) => {
      // It also tells of what it found on the way, and that is not trouble.
      const more = now.deposits.length > found
      found = now.deposits.length
      setKnown((before) => {
        // It starts from the first ledger each time, so what was seen before stays until it is seen again.
        const again = new Set(now.deposits.map((deposit) => deposit.eventId))
        return {
          deposits: [...before.deposits.filter((deposit) => !again.has(deposit.eventId)), ...now.deposits],
          checked: before.checked || now.upToDate,
          trouble: !now.upToDate && !more,
          forgotten: before.forgotten || now.forgotten !== null,
        }
      })
    })
    const enough = setTimeout(() => setResting(true), LOOK_FOR_MS)
    return () => {
      stop.abort()
      clearTimeout(enough)
    }
  }, [looking, asked, network, contract, fromLedger])

  const { waitToKnowMs } = DEPOSIT_NETWORKS[network]
  useEffect(() => {
    if (waitToKnowMs === null) return
    const timer = setTimeout(() => setWaited(true), waitToKnowMs)
    return () => clearTimeout(timer)
  }, [waitToKnowMs])

  const look = useCallback(() => {
    setResting(false)
    setAsked((times) => times + 1)
  }, [])

  const { deposits, ...rest } = known
  return { ...rest, cameIn: cameInFor({ id, asset, amount }, deposits), late: waited && !known.checked, resting, look }
}
