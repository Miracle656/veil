/**
 * @jest-environment node
 *
 * The markets the wallet lists, against what is recorded as deployed.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { StrKey } from '@stellar/stellar-sdk'

import {
  DEFAULT_MARKET,
  PERPS_MARKETS,
  leverageWords,
  listed,
  marketBySlug,
  oracleCountWords,
  pairOf,
  toleranceOf,
  toleranceWords,
  type PerpsMarketInfo,
} from '../perpsMarkets'
import { TESTNET_PRICE_GUARD } from '../priceGuard'

const contractsDefi = join(__dirname, '../../../../contracts-defi')
const read = (path: string) => JSON.parse(readFileSync(join(contractsDefi, path), 'utf8'))
const { testnet } = read('deployments.json')

describe('the perps markets', () => {
  it('lists each market as deployed, with its guard and what the guard reads', () => {
    const settings = read('scripts/testnet-perps.json')
    const feeds: { asset: object; sources: unknown[]; max_dev_bps: number }[] = read('scripts/testnet-feeds.json')
    for (const m of PERPS_MARKETS) {
      const record = testnet.perps.markets[m.code]
      expect(record).toBeDefined()
      expect(m.contract).toBe(record.contract)
      expect(m.guard).toBe(record.guard)

      const { asset, config } = settings[m.code]
      expect(m.asset).toEqual(asset.Stellar ? { stellar: asset.Stellar } : { symbol: asset.Other })
      expect(m.maxLeverage).toBe(config.max_leverage)
      const feed = feeds.find((f) => JSON.stringify(f.asset) === JSON.stringify(asset))
      expect(feed).toBeDefined()
      expect(m.sources).toHaveLength(feed!.sources.length)
      expect(m.toleranceBps).toBe(feed!.max_dev_bps)
    }
  })

  it('prices what it shows from the guard the XLM market reads', () => {
    expect(TESTNET_PRICE_GUARD).toBe(testnet.perps.markets.XLM.guard)
  })

  it('gives every market its own name and contract', () => {
    for (const key of ['slug', 'code', 'contract'] as const) {
      expect(new Set(PERPS_MARKETS.map((m) => m[key])).size).toBe(PERPS_MARKETS.length)
    }
    for (const m of PERPS_MARKETS) expect(StrKey.isValidContract(m.contract)).toBe(true)
  })

  it('gives every market what its guard and its words need', () => {
    for (const m of PERPS_MARKETS) {
      expect(StrKey.isValidContract(m.guard)).toBe(true)
      // The guard needs at least two fresh oracles, and reads up to five.
      expect(m.sources.length).toBeGreaterThanOrEqual(2)
      expect(m.sources.length).toBeLessThanOrEqual(5)
      expect(m.toleranceBps).toBeGreaterThan(0)
      expect(Number.isInteger(m.maxLeverage) && m.maxLeverage >= 1).toBe(true)
    }
  })

  it('finds a market by its name in an address, and opens the first one for any other', () => {
    expect(marketBySlug('XLM')).toBe(DEFAULT_MARKET)
    expect(marketBySlug('doge')).toBe(DEFAULT_MARKET)
    expect(marketBySlug(null)).toBe(DEFAULT_MARKET)
    expect(pairOf(DEFAULT_MARKET)).toBe('XLM-USD')
  })
})

describe('words that hold for every market listed', () => {
  /** A market made up for the words, from the XLM one. */
  const market = (code: string, change: Partial<PerpsMarketInfo> = {}): PerpsMarketInfo => ({
    ...DEFAULT_MARKET,
    slug: code.toLowerCase(),
    code,
    ...change,
  })
  const three = [
    market('XLM'),
    market('BTC', { toleranceBps: 100, maxLeverage: 20, sources: ['Reflector', 'RedStone'] }),
    market('ETH', { toleranceBps: 100, maxLeverage: 20 }),
  ]

  it('says a tolerance once where every market has it, and market by market where they differ', () => {
    for (const m of PERPS_MARKETS) expect(toleranceWords(PERPS_MARKETS)).toContain(toleranceOf(m))
    expect(toleranceWords([market('XLM'), market('BTC')])).toBe('1.5%')
    expect(toleranceWords(three)).toBe('1.5% for XLM and 1% for BTC and ETH')
    expect([150, 100, 125, 75].map((toleranceBps) => toleranceOf({ toleranceBps }))).toEqual(['1.5%', '1%', '1.25%', '0.75%'])
  })

  it('says the most leverage each market allows', () => {
    expect(leverageWords([DEFAULT_MARKET])).toBe('10x')
    expect(leverageWords(three)).toBe('10x for XLM and 20x for BTC and ETH')
    expect(leverageWords(three.map((m) => ({ ...m, maxLeverage: 5 })))).toBe('5x')
  })

  it('counts the oracles behind the markets', () => {
    expect(oracleCountWords([DEFAULT_MARKET])).toBe('three')
    expect(oracleCountWords(three)).toBe('two or three')
  })

  it('lists names as a sentence does', () => {
    expect(listed([])).toBe('')
    expect(listed(['XLM'])).toBe('XLM')
    expect(listed(['XLM', 'BTC'])).toBe('XLM and BTC')
    expect(listed(['XLM', 'BTC', 'ETH'])).toBe('XLM, BTC and ETH')
    expect(listed(['two', 'three'], 'or')).toBe('two or three')
  })
})
