import { useCallback, useEffect } from 'react'

import { useReads, type Read } from './useReads'
import { readVenueLabels, type PlaceLabel } from '@/lib/yield/labels'
import { readSpendingFunds, type SpendingFunds } from '@/lib/yield/spending'
import { BLEND_LENDING_POOLS_TESTNET, DEFINDEX_USDC_VAULT_TESTNET } from '@/lib/yield/testnet'
import { quoteTestUsdc } from '@/lib/yield/testUsdc'
import { readYieldGroup, type YieldGroup } from '@/lib/yield/venues'

/** How often the places and the spending account are read again while the screen is open. */
const REFRESH_MS = 60_000
/** How long the amount to swap must stay the same before Soroswap is asked for a quote. */
const QUOTE_WAIT_MS = 400
/** How often Soroswap is asked again while the quote is on screen: its rate moves a lot on testnet. */
const QUOTE_EVERY_MS = 20_000

/** The places that carry labels, as lib/yield/labels.ts takes them: Blend's two testnet pools and DeFindex's vault. */
export const LABELLED_PLACES: readonly { kind: 'pool' | 'vault'; id: string }[] = [
  ...BLEND_LENDING_POOLS_TESTNET.map((pool) => ({ kind: 'pool' as const, id: pool.id })),
  { kind: 'vault', id: DEFINDEX_USDC_VAULT_TESTNET.id },
]

/** Runs `read` now and then every `ms`, until what it depends on changes. Nothing to run is null. */
function useEvery(ms: number, read: (() => void) | null) {
  useEffect(() => {
    if (!read) return
    read()
    const timer = setInterval(read, ms)
    return () => clearInterval(timer)
  }, [ms, read])
}

/**
 * Everything the yield screen reads (app/yield): the places side by side with
 * the spending account's money in each, what the spending account holds, and
 * the labels on each place. Nothing is read while `enabled` is false, or read
 * again on a timer while something is being sent (`busy`); when that ends, the
 * places and the spending account are read again. Labels change slowly: they
 * are read when the screen opens, and again when asked.
 */
export function useYield({ owner, enabled, busy }: { owner: string | null; enabled: boolean; busy: boolean }) {
  const [groups, loadGroup] = useReads<YieldGroup>()
  const [funds, loadFunds] = useReads<SpendingFunds | null>()
  const [labels, loadLabels] = useReads<PlaceLabel[] | null>()

  const readPlaces = useCallback(() => {
    void loadGroup('group', readYieldGroup(owner))
    if (owner) void loadFunds('spending', readSpendingFunds(owner))
  }, [owner, loadGroup, loadFunds])

  const readLabels = useCallback(() => {
    for (const place of LABELLED_PLACES) void loadLabels(place.id, readVenueLabels(place))
  }, [loadLabels])

  /** Reads everything again, labels included. */
  const readAll = useCallback(() => {
    readPlaces()
    readLabels()
  }, [readPlaces, readLabels])

  useEvery(REFRESH_MS, enabled && !busy ? readPlaces : null)
  useEffect(() => {
    if (enabled) readLabels()
  }, [enabled, readLabels])

  return {
    group: groups.group as Read<YieldGroup> | undefined,
    spending: funds.spending as Read<SpendingFunds | null> | undefined,
    labels,
    readAll,
  }
}

/**
 * Soroswap's quote for swapping `xlmIn` stroops of test XLM to Blend's test
 * USDC, asked once the amount has stood still for a moment, and again every
 * QUOTE_EVERY_MS while it is shown, so the least the screen shows stays near
 * the rate of the moment. Undefined while there is nothing to quote.
 */
export function useTestUsdcQuote(xlmIn: bigint | null, enabled: boolean): Read<bigint | null> | undefined {
  const [quotes, loadQuote] = useReads<bigint | null>()
  const asked = enabled && xlmIn !== null ? xlmIn.toString() : null

  useEffect(() => {
    if (asked === null) return
    const read = () => void loadQuote(asked, quoteTestUsdc(BigInt(asked)))
    let every: ReturnType<typeof setInterval> | undefined
    const first = setTimeout(() => {
      read()
      every = setInterval(read, QUOTE_EVERY_MS)
    }, QUOTE_WAIT_MS)
    return () => {
      clearTimeout(first)
      if (every !== undefined) clearInterval(every)
    }
  }, [asked, loadQuote])

  return asked === null ? undefined : quotes[asked]
}
