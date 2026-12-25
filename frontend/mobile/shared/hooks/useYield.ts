// Copied from frontend/wallet/hooks/useYield.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { useCallback, useEffect, useMemo } from 'react'

import { useReads, type Read } from './useReads'
import { readVenueLabels, type PlaceLabel } from '../lib/yield/labels'
import { readFee, type YieldPlace } from '../lib/yield/move'
import { readSpendingFunds, type SpendingFunds } from '../lib/yield/spending'
import { placesOn } from '../lib/yield/places'
import { quoteTestUsdc } from '../lib/yield/testUsdc'
import { readYieldGroup, type YieldGroup } from '../lib/yield/venues'

/** How often the places and the spending account are read again while the screen is open. */
const REFRESH_MS = 60_000
/** How long the amount to swap must stay the same before Soroswap is asked for a quote. */
const QUOTE_WAIT_MS = 400
/** How often Soroswap is asked again while the quote is on screen: its rate moves a lot on testnet. */
const QUOTE_EVERY_MS = 20_000
/** How long an amount must stay the same before the network is asked what its transaction would cost. */
const FEE_WAIT_MS = 600

/**
 * The places whose labels are read, as lib/yield/labels.ts takes them: every
 * place on the network, and one that is only to take money out of once it is
 * on the screen, for someone who has money there.
 */
function labelledPlaces(shown: readonly string[]): { kind: 'pool' | 'vault'; id: string }[] {
  return placesOn()
    .places.filter(({ id, takeOutOnly }) => !takeOutOnly || shown.includes(id))
    .map(({ kind, id }) => ({ kind, id }))
}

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

  const takeOutOnly = (groups.group?.value?.venues ?? []).filter((venue) => venue.takeOutOnly).map((venue) => venue.id).join(' ')
  const labelled = useMemo(() => labelledPlaces(takeOutOnly.split(' ')), [takeOutOnly])
  const readLabels = useCallback(() => {
    for (const place of labelled) void loadLabels(place.id, readVenueLabels(place))
  }, [labelled, loadLabels])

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

/**
 * What the network would ask at most for a transaction the screen offers, in
 * stroops, simulated for that account and amount (null is all of it). While
 * another amount is asked about it stays what it was, since the fee hardly
 * depends on the amount. Undefined until one was simulated: the words then say
 * what it usually is (lib/yield/lend.ts).
 */
export function useFee(action: 'put' | 'out', place: YieldPlace | null, account: string | null, amount: bigint | null, enabled = true): bigint | undefined {
  const [fees, loadFee] = useReads<bigint>()
  const { kind, id, asset } = place ?? {}
  const name = kind && id && account ? `${action} ${id} ${account}` : null
  const asked = amount === null ? null : amount.toString()

  useEffect(() => {
    if (!enabled || name === null || !kind || !id || !asset || !account) return
    const wait = setTimeout(() => {
      const read = async () => readFee(action, { kind, id, asset }, account, asked === null ? null : BigInt(asked))
      void loadFee(name, read())
    }, FEE_WAIT_MS)
    return () => clearTimeout(wait)
  }, [enabled, name, action, kind, id, asset, account, asked, loadFee])

  return name === null ? undefined : fees[name]?.value
}
