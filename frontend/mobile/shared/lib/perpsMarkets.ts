// Copied from frontend/wallet/lib/perpsMarkets.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The perps markets the wallet trades, on testnet: one contract for each
 * asset, all running the same code (contracts-defi/perps).
 *
 * A market's asset, guard and settings were fixed when it was deployed, and
 * `market()` gives them (lib/perps.ts). Here is what a screen needs before it
 * has asked, and what the contract does not know: names, oracles and how many
 * decimals to show. contracts-defi/deployments.json is the record;
 * lib/__tests__/perpsMarkets.test.ts checks this list against it.
 *
 * The wallet reads and trades a contract only while its own answer names the
 * guard and asset listed here (lib/perps.ts readMarket), and the words that
 * speak of every market are made from this list, so adding a market is adding
 * its entry.
 */
import type { GuardAsset } from './priceGuard'
import type { ReflectorAsset } from './reflectorHistory'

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
  /**
   * The most leverage it was deployed to allow: its settings' max_leverage.
   * The contract's own config says it once read; this is for words that
   * cannot wait for that.
   */
  maxLeverage: number
  /** How many decimals its price is shown with. */
  digits: number
  /**
   * Where its chart's prices come from: trades on Stellar's own exchange,
   * read through Horizon, or the records Reflector publishes on Stellar
   * testnet (lib/perpsMarketData.ts).
   */
  chart: { source: 'horizon'; pair: string; venue: string } | { source: 'reflector'; asset: ReflectorAsset }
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
    maxLeverage: 10,
    digits: 5,
    chart: { source: 'horizon', pair: 'XLM/USDC', venue: 'Stellar’s mainnet exchange' },
  },
  {
    slug: 'btc',
    code: 'BTC',
    name: 'Bitcoin',
    contract: 'CB4HQA33YHLCW57ELDOY6X2UJ7OXOYEVKUQLAA7BRYGIESWRF57SZYHC',
    guard: 'CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55',
    asset: { symbol: 'BTC' },
    sources: ORACLES,
    toleranceBps: 100,
    maxLeverage: 10,
    digits: 2,
    chart: { source: 'reflector', asset: 'BTC' },
  },
  {
    slug: 'eth',
    code: 'ETH',
    name: 'Ether',
    contract: 'CASV6TODLODPBEQQ2HUSG272YJ2M7GFXHQMWATRKQIDOBOZQXNLIC2HR',
    guard: 'CANIGO3GGLPI2M4QKTLII65ZDZUM2VNQY2XXANZBRFGNHVCGXL2U5C55',
    asset: { symbol: 'ETH' },
    sources: ORACLES,
    toleranceBps: 100,
    maxLeverage: 10,
    digits: 2,
    chart: { source: 'reflector', asset: 'ETH' },
  },
]

/** The market /perps opens with when the address names none. */
export const DEFAULT_MARKET = PERPS_MARKETS[0]

/** The market an address names, or the default when it names none of them. */
export function marketBySlug(slug: string | null | undefined): PerpsMarketInfo {
  return PERPS_MARKETS.find((m) => m.slug === slug?.toLowerCase()) ?? DEFAULT_MARKET
}

/** "BTC-USD". */
export function pairOf(market: Pick<PerpsMarketInfo, 'code'>): string {
  return `${market.code}-USD`
}

// ---- Words that hold for every market listed ----
// Each takes the list it speaks of, so a screen or a test can give it another.

/** Names in a sentence: "Reflector, RedStone and Chainlink", or "two or three" with another word. */
export function listed(names: readonly string[], word = 'and'): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${word} ${names[names.length - 1]}`
}

/**
 * Something each market has, said once where they all agree and market by
 * market where they do not: "1.5%", or "1.5% for XLM and 1% for BTC and ETH".
 */
function perMarket(markets: readonly PerpsMarketInfo[], said: (market: PerpsMarketInfo) => string): string {
  const groups = new Map<string, string[]>()
  for (const market of markets) {
    const value = said(market)
    groups.set(value, [...(groups.get(value) ?? []), market.code])
  }
  if (groups.size < 2) return [...groups.keys()].join('')
  return listed([...groups].map(([value, codes]) => `${value} for ${listed(codes)}`))
}

/** How far a market's oracles may differ before nothing trades, in percent: 150 basis points is "1.5%". */
export function toleranceOf(market: Pick<PerpsMarketInfo, 'toleranceBps'>): string {
  return `${Number((market.toleranceBps / 100).toFixed(2))}%`
}

/** The markets' tolerances: "1.5%", or "1.5% for XLM and 1% for BTC and ETH". */
export function toleranceWords(markets: readonly PerpsMarketInfo[]): string {
  return perMarket(markets, toleranceOf)
}

/** The most leverage the markets allow, from the list: "10x", or "10x for XLM and 20x for BTC and ETH". */
export function leverageWords(markets: readonly PerpsMarketInfo[]): string {
  return perMarket(markets, (market) => `${market.maxLeverage}x`)
}

const COUNTS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']

/** How many oracles price each market: "three", or "two or three" where they differ. */
export function oracleCountWords(markets: readonly PerpsMarketInfo[]): string {
  const counts = [...new Set(markets.map((market) => market.sources.length))].sort((a, b) => a - b)
  return listed(counts.map((count) => COUNTS[count] ?? String(count)), 'or')
}
