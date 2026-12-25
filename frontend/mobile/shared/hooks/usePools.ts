// Copied from frontend/wallet/hooks/usePools.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { useCallback, useEffect, useMemo, useRef } from 'react'

import { useReads, type Read } from './useReads'
import { getNetwork } from '../lib/network'
import { readPoolAccount, type PoolAccount } from '../lib/pools/account'
import { listPools, poolsIn, readPools, unsizedPools, verifiedPoolIds, type PoolsRead } from '../lib/pools/list'
import { within } from '../lib/timeLimit'

/** How often the pools on the screen and the spending account are read again while it is open. */
const REFRESH_MS = 60_000
/** How long the pools wait for the account: asked for together, they take the connections it needs. */
const ACCOUNT_FIRST_MS = 2_000

/**
 * The pools worth reading again: those on the list, those that did not answer,
 * and those left out for want of a price. The rest are small, or do not exist.
 */
function worthAsking(read: PoolsRead): string[] {
  const network = getNetwork().name
  const pools = poolsIn(read.answers, network)
  const listed = listPools(pools, read.prices, [], network).map(({ pool }) => pool.id)
  const unsized = unsizedPools(pools, read.prices, [], network).map(({ id }) => id)
  const unread = Object.entries(read.answers).flatMap(([id, { status }]) => (status === 'error' ? [id] : []))
  return [...listed, ...unsized, ...unread]
}

/** What the account has, with the pools it turned out to be in that were not being read already. */
interface Mine {
  account: PoolAccount
  besides: PoolsRead
  /** The `round` it was asked in. */
  round: number
}

const together = (first: PoolsRead | undefined, over: PoolsRead | null): PoolsRead => ({
  answers: { ...first?.answers, ...over?.answers },
  prices: { ...first?.prices, ...over?.prices },
})

/**
 * Everything the pools screen reads (app/pools): the pools of verified tokens
 * with those the account is in, market prices for them, and what the account
 * has. The account is asked for first, and the pools wait a moment for it at
 * most. Nothing is read while `enabled` is false, or again on a timer while
 * something is being sent (`busy`); when that ends, all of it is.
 *
 * `round` goes up with each transaction. All is then read again, and until the
 * account has been, what it had before is not given: it is not known.
 */
export function usePools({ owner, enabled, busy, round }: { owner: string | null; enabled: boolean; busy: boolean; round: number }) {
  const [{ pools }, loadPools] = useReads<PoolsRead>()
  const [{ mine }, loadMine] = useReads<Mine>()
  const last = useRef<{ pools?: PoolsRead; mine?: Mine }>({})
  last.current = { pools: pools?.value, mine: mine?.value }

  const read = useCallback(
    (everything: boolean) => {
      const net = getNetwork()
      const before = last.current
      // A pool the account is in is read whatever is in it.
      const held = Object.keys(before.mine?.account.shares ?? {})
      const asked = [...(everything || !before.pools ? verifiedPoolIds(net.name) : worthAsking(before.pools)), ...held]
      const asking = owner ? readPoolAccount(owner, net) : null
      const first = asking && within(asking.catch(() => null), ACCOUNT_FIRST_MS)
      void loadPools('pools', first ? first.then(() => readPools(asked, net)) : readPools(asked, net))
      if (!asking) return
      const readMine = async (): Promise<Mine> => {
        const account = await asking
        const more = Object.keys(account.shares).filter((id) => !asked.includes(id))
        // One that does not answer is missing here, and the screen says it could not be read.
        const found = more.length > 0 ? await readPools(more, net).catch(() => null) : null
        return { account, besides: together(before.mine?.besides, found), round }
      }
      void loadMine('mine', readMine())
    },
    [owner, round, loadMine, loadPools],
  )
  const readAll = useCallback(() => read(true), [read])

  useEffect(() => {
    if (!enabled || busy) return
    read(!last.current.pools)
    const timer = setInterval(() => read(false), REFRESH_MS)
    return () => clearInterval(timer)
  }, [enabled, busy, read])

  return useMemo(
    () => ({
      // What was read with the rest is newer than what was read beside it.
      pools: pools && { ...pools, value: pools.value && together(mine?.value?.besides, pools.value) },
      account: mine && { ...mine, value: mine.value?.round === round ? mine.value.account : undefined },
      readAll,
    }),
    [pools, mine, round, readAll],
  ) satisfies { pools: Read<PoolsRead> | undefined; account: Read<PoolAccount> | undefined; readAll: () => void }
}
