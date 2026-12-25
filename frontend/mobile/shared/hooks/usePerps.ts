// Copied from frontend/wallet/hooks/usePerps.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { useCallback, useEffect } from 'react'
import { Horizon } from '@stellar/stellar-sdk'

import { useReads } from './useReads'
import { isHorizonNotFound } from '../lib/horizonError'
import type { VeilNetwork } from '../lib/network'
import { spendingUnits } from '../lib/payPerUse'
import { parseUsdc, readHoldings, readMarket, type PerpsHolding, type PerpsMarket } from '../lib/perps'
import { readDayChange, readPrices, readTrades, type MarketTrade, type PricePoint } from '../lib/perpsMarketData'
import { PERPS_MARKETS, type PerpsMarketInfo } from '../lib/perpsMarkets'
import { readGuardInspection, type GuardInspection } from '../lib/priceGuard'

/** How often prices, positions and balances are read again while the screen is open. */
const REFRESH_MS = 30_000
const CHART_REFRESH_MS = 60_000
/** The day's change moves slowly. */
const CHANGE_REFRESH_MS = 5 * 60_000

/** The name a market's prices for a period are kept under. */
export const pricesKey = (market: PerpsMarketInfo, periodMs: number) => `${market.slug}:${periodMs}`

/** The spending account's XLM in stroops, which has seven decimals like USDC. None when it is not on the network yet. */
async function readXlm(horizonUrl: string, account: string): Promise<bigint | null> {
  const loaded = await new Horizon.Server(horizonUrl).loadAccount(account).catch((err: unknown) => {
    if (isHorizonNotFound(err)) return null
    throw err
  })
  if (!loaded) return 0n
  const native = loaded.balances.find((b) => b.asset_type === 'native')
  return native ? parseUsdc(native.balance) : null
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
 * Everything the perps screen reads (app/perps), by market: each market and the
 * trader's positions in it, then the chosen market's guard, trades and chart.
 * Each part shows as soon as it arrives, and a market seen before shows what
 * was last read of it at once. Nothing is read while `enabled` is false, or
 * read again on a timer while a trade is `busy`. What is read of a market's
 * contract fails, with a sentence that says so, when the contract is not the
 * market lib/perpsMarkets.ts lists (lib/perps.ts readMarket).
 */
export function usePerps({
  network,
  owner,
  current,
  periodMs,
  enabled,
  busy,
}: {
  network: VeilNetwork
  /** The spending account, or null while there is none to read. */
  owner: string | null
  current: PerpsMarketInfo
  periodMs: number
  enabled: boolean
  busy: boolean
}) {
  const [markets, loadMarket] = useReads<PerpsMarket>()
  const [holdings, loadHoldings] = useReads<PerpsHolding[]>()
  const [guards, loadGuard] = useReads<GuardInspection>()
  const [trades, loadTrades] = useReads<MarketTrade[]>()
  const [balances, loadBalance] = useReads<bigint | null>()
  const [prices, loadPrices] = useReads<PricePoint[]>()
  const [changes, loadChange] = useReads<number | null>()

  const readMarkets = useCallback(() => {
    for (const m of PERPS_MARKETS) void loadMarket(m.slug, readMarket(network, m))
  }, [network, loadMarket])

  const readAccount = useCallback(() => {
    if (!owner) return
    for (const m of PERPS_MARKETS) void loadHoldings(m.slug, readHoldings(network, m, owner))
    void loadBalance('usdc', spendingUnits('USDC', owner))
    void loadBalance('xlm', readXlm(network.horizonUrl, owner))
  }, [network, owner, loadHoldings, loadBalance])

  const readCurrent = useCallback(() => {
    void loadGuard(current.slug, readGuardInspection(current, network))
    void loadTrades(current.slug, readTrades(network, current))
  }, [network, current, loadGuard, loadTrades])

  const readChart = useCallback(
    () => void loadPrices(pricesKey(current, periodMs), readPrices(current, periodMs)),
    [current, periodMs, loadPrices],
  )

  const readChanges = useCallback(() => {
    for (const m of PERPS_MARKETS) void loadChange(m.slug, readDayChange(m))
  }, [loadChange])

  // A trade reads everything again when it ends, so the timers wait for it.
  const on = enabled && !busy
  useEvery(REFRESH_MS, on ? readMarkets : null)
  useEvery(REFRESH_MS, on ? readAccount : null)
  useEvery(REFRESH_MS, on ? readCurrent : null)
  useEvery(CHART_REFRESH_MS, enabled ? readChart : null)
  useEvery(CHANGE_REFRESH_MS, enabled ? readChanges : null)

  return { markets, holdings, guards, trades, balances, prices, changes, readChart }
}
