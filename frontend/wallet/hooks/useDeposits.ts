import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { DEPOSIT_NETWORKS } from '@/lib/depositNetworks'
import { depositAddresses, type ChangedList, type DepositAddress } from '@/lib/depositAddresses'
import {
  allDepositsSeen,
  dismissForgotten,
  sortDeposits,
  standingOn,
  updateAllDeposits,
  type AllSeen,
  type CameIn,
  type DepositsSeen,
  type SortedDeposits,
} from '@/lib/muxedDeposits'
import { getNetworkName } from '@/lib/network'

/** An RPC in trouble is asked less and less often, down to this. */
const LONGEST_WAIT_MS = 60_000

/** Whether more money is expected: an address that asks for no amount can always be paid again. */
const mayBePaid = ({ address, cameIn }: { address: DepositAddress; cameIn: CameIn }) =>
  address.amount === null || cameIn.state === 'waiting' || cameIn.state === 'part'

export interface Deposits extends SortedDeposits {
  list: DepositAddress[]
  forgotten: DepositsSeen['forgotten']
  /** 'first': nothing has been read on this visit yet. 'failed': what is shown is what was seen before. */
  look: 'first' | 'good' | 'failed'
  /** When the network last answered, in Unix milliseconds. */
  lookedAt: number | null
  /** Whether it looks again by itself: not when every address has all it asked for. */
  waiting: boolean
  /** Where the last look at each contract or account ended: what is after it came in since. */
  readTo: AllSeen['readTo']
  /** False when this browser did not store the list. */
  listKept: boolean
  /** False when it did not store all that came in. */
  paymentsKept: boolean
  /** Shows a list that was just changed. */
  changed: (next: ChangedList) => void
  lookNow: () => void
  /** Puts away the notice about payments that the network has forgotten. */
  dismiss: () => void
}

/**
 * A wallet's deposit addresses and what came in to each. Shows what this device
 * knows at once, then asks the network, and again every few seconds while the
 * page is seen and more money may come. Null until the wallet is known.
 * `spending` is its spending account (G…), as far as that is known.
 */
export function useDeposits(wallet: string | null, spending: string | null): Deposits | null {
  const [list, setList] = useState<DepositAddress[] | null>(null)
  const [seen, setSeen] = useState<AllSeen | null>(null)
  const [look, setLook] = useState<Deposits['look']>('first')
  const [lookedAt, setLookedAt] = useState<number | null>(null)
  const [listKept, setListKept] = useState(true)
  const [paymentsKept, setPaymentsKept] = useState(true)
  const [byHand, setByHand] = useState(0)
  /** When the network was last asked, so that a change to the list or a tab shown again does not ask it too soon. */
  const asked = useRef(-Infinity)

  useEffect(() => {
    if (!wallet) return
    const kept = depositAddresses(wallet)
    setList(kept)
    setSeen(allDepositsSeen(standingOn(wallet, spending, kept)))
  }, [wallet, spending])

  useEffect(() => {
    if (!wallet || !list || list.length === 0) return
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    /** The least time between two looks at the network, whatever asks for one but the person. */
    const every = DEPOSIT_NETWORKS[getNetworkName()].ownerLooksMs
    let failures = 0
    let looking = false

    const lookAfter = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => void lookNow(), Math.max(0, asked.current + ms - Date.now()))
    }
    const lookNow = async () => {
      if (looking || document.hidden) return
      looking = true
      asked.current = Date.now()
      const next = await updateAllDeposits(standingOn(wallet, spending, list), list, stop.signal)
      looking = false
      if (stop.signal.aborted) return
      failures = next.end === 'failed' ? failures + 1 : 0
      setSeen(next)
      setPaymentsKept(next.kept)
      setLook(failures > 0 ? 'failed' : 'good')
      if (failures === 0) setLookedAt(Date.now())
      if (failures > 0 || sortDeposits(list, next.deposits).addresses.some(mayBePaid)) {
        lookAfter(Math.min(every * 2 ** failures, LONGEST_WAIT_MS))
      }
    }
    // Hidden, it stops: a timer that ends then asks nothing and sets no other.
    const onVisible = () => {
      if (!document.hidden) lookAfter(every)
    }

    lookAfter(every)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [wallet, spending, list, byHand])

  const changed = useCallback((next: ChangedList) => {
    setList(next.list)
    setListKept(next.kept)
  }, [])
  const lookNow = useCallback(() => {
    asked.current = -Infinity
    setByHand((n) => n + 1)
  }, [])
  const dismiss = useCallback(() => {
    if (!wallet) return
    dismissForgotten(wallet)
    setSeen((now) => now && { ...now, forgotten: null })
  }, [wallet])

  const sorted = useMemo(() => (list && seen ? sortDeposits(list, seen.deposits) : null), [list, seen])
  if (!list || !seen || !sorted) return null
  return {
    ...sorted,
    list,
    forgotten: seen.forgotten,
    look,
    lookedAt,
    waiting: sorted.addresses.some(mayBePaid),
    readTo: seen.readTo,
    listKept,
    paymentsKept,
    changed,
    lookNow,
    dismiss,
  }
}
