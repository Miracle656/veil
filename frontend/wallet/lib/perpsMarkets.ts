/**
 * The perps markets the wallet trades, on testnet: one contract for each
 * asset, all running the same code (contracts-defi/perps).
 *
 * A market's asset, guard and settings were fixed when it was deployed, and
 * `market()` gives them (lib/perps.ts). Here is what a screen needs before it
 * has asked, and what the contract does not know: names, oracles and how many
 * decimals to show. contracts-defi/deployments.json is the record;
 * lib/__tests__/perpsMarkets.test.ts checks this list against it.
 */
import type { GuardAsset } from './priceGuard'

export interface PerpsMarketInfo {
  /** Its name in an address: /perps?market=btc. */
  slug: string
  /** The asset it trades, as in "BTC-USD" and "Bitcoin". */
  code: string
  name: string
  contract: string
  /** The price guard it was deployed with, and the guard's key for the asset. */
  guard: string
  asset: GuardAsset
  /** The oracles the guard reads for the asset, in its order, and how far they may differ, in basis points. */
  sources: readonly string[]
  toleranceBps: number
  /** How many decimals its price is shown with. */
  digits: number
  /**
   * What its chart draws, and where that trades. Kraken's is read by its name
   * there; without one the prices are from Stellar's own exchange
   * (lib/perpsMarketData.ts).
   */
  chart: { pair: string; venue: string; kraken?: string }
}

const ORACLES = ['Reflector', 'RedStone', 'Chainlink'] as const

export const PERPS_MARKETS: readonly PerpsMarketInfo[] = [
  {
    slug: 'xlm',
    code: 'XLM',
    name: 'Stellar Lumens',
    contract: 'CCDQA4JPAD7GCNVDOGJS3MCCYMFYI5YY64MKHUJEWZBK7DEC3BF25U26',
    guard: 'CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD',
    asset: { stellar: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' },
    sources: ORACLES,
    toleranceBps: 150,
    digits: 5,
    chart: { pair: 'XLM/USDC', venue: 'Stellar’s mainnet exchange' },
  },
]

/** The market /perps opens with when the address names none. */
export const DEFAULT_MARKET = PERPS_MARKETS[0]

/** The market an address names, or the default when it names none of them. */
export function marketBySlug(slug: string | null | undefined): PerpsMarketInfo {
  return PERPS_MARKETS.find((m) => m.slug === slug?.toLowerCase()) ?? DEFAULT_MARKET
}

/** "BTC-USD". */
export function pairOf(market: PerpsMarketInfo): string {
  return `${market.code}-USD`
}
