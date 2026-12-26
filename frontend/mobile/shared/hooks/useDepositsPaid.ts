// Copied from frontend/wallet/hooks/useDepositsPaid.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/** What this browser paid to one address a moment ago, and what became of it (lib/depositsPaid.ts). */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import type { DepositRequest } from '../lib/depositToPay'
import { DEPOSIT_NETWORKS } from '../lib/depositNetworks'
import { depositsPaidIn, depositsPaidText, onDepositsPaid, outcomeOf, settlePaid, type PaidDeposit } from '../lib/depositsPaid'
import { cameInFor, readDeposits, type CameIn } from '../lib/muxedDeposits'
import type { VeilNetworkName } from '../lib/network'
import { wait } from '../lib/rpcAsk'
import { whatBecame } from '../lib/unconfirmed'

/** How often a payment that nobody confirmed is looked up. */
const LOOK_UP_EVERY_MS = 4_000

/** The payments to `address`, newest first. One in doubt is looked up until the network says what became of it. */
export function useDepositsPaid(address: string | null, network: VeilNetworkName): PaidDeposit[] {
  const text = useSyncExternalStore(onDepositsPaid, depositsPaidText, () => '[]')
  const paid = useMemo(() => depositsPaidIn(text).filter((one) => one.address === address && one.network === network), [text, address, network])
  const doubt = paid.find(({ is }) => is === 'sent')
  const { hash, until } = doubt ?? {}
  useEffect(() => {
    if (!hash || until === undefined) return
    const stop = new AbortController()
    void (async () => {
      while (!stop.signal.aborted) {
        // The nodes forget one after a day or more. An older one is looked up where all of them are kept.
        const old = Date.now() / 1000 > until + 3_600
        const outcome = old ? await whatBecame(network, hash, until) : await outcomeOf(network, hash, until, stop.signal)
        if (stop.signal.aborted) return
        if (outcome) return settlePaid(hash, outcome === 'paid' || outcome === 'went-through' ? 'landed' : 'gone')
        await wait(LOOK_UP_EVERY_MS, stop.signal)
      }
    })()
    return () => stop.abort()
  }, [hash, until, network])
  return paid
}

/**
 * What came in already for a link that asks for an amount, looked up once when
 * it is filled in. 'unknown' when the network did not say, and null until it has
 * and for an address that asks for no amount: more can always come to that.
 */
export function useAlreadyPaid(asked: DepositRequest | null): CameIn | 'unknown' | null {
  const [found, setFound] = useState<{ of: string; is: CameIn | 'unknown' } | null>(null)
  const key = asked?.amount ? `${asked.network} ${asked.address} ${asked.asset} ${asked.amount}` : null
  useEffect(() => {
    if (!asked || !key) return
    const stop = new AbortController()
    const { network, contract, fromLedger } = asked
    // Where looking can take minutes it says so after a while, and still says what it finds.
    const { waitToKnowMs } = DEPOSIT_NETWORKS[network]
    const slow = waitToKnowMs === null ? undefined : setTimeout(() => setFound({ of: key, is: 'unknown' }), waitToKnowMs)
    void readDeposits({ network, contract, firstLedger: fromLedger, signal: stop.signal }).then(({ deposits, end }) => {
      if (stop.signal.aborted) return
      clearTimeout(slow)
      const is = cameInFor(asked, deposits)
      // What was found counts, also when the reading stopped half way.
      setFound({ of: key, is: end === 'all' || is.state !== 'waiting' ? is : 'unknown' })
    })
    return () => {
      stop.abort()
      clearTimeout(slow)
    }
  // `key` is all of it that matters: what is still to come changes with the answer.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return found && found.of === key ? found.is : null
}
