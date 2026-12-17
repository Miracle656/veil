/**
 * @jest-environment node
 *
 * The markets the wallet lists, against what is recorded as deployed.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { StrKey } from '@stellar/stellar-sdk'

import { DEFAULT_MARKET, PERPS_MARKETS, marketBySlug, pairOf } from '../perpsMarkets'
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

      const { asset } = settings[m.code]
      expect(m.asset).toEqual(asset.Stellar ? { stellar: asset.Stellar } : { symbol: asset.Other })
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

  it('finds a market by its name in an address, and opens the first one for any other', () => {
    expect(marketBySlug('XLM')).toBe(DEFAULT_MARKET)
    expect(marketBySlug('doge')).toBe(DEFAULT_MARKET)
    expect(marketBySlug(null)).toBe(DEFAULT_MARKET)
    expect(pairOf(DEFAULT_MARKET)).toBe('XLM-USD')
  })
})
