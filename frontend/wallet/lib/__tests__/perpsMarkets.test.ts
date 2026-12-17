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
  it('lists the deployed XLM market, with its guard and what the guard reads', () => {
    expect(DEFAULT_MARKET.contract).toBe(testnet.perps.contract)
    expect(DEFAULT_MARKET.guard).toBe(testnet.perps.guard)
    expect(TESTNET_PRICE_GUARD).toBe(testnet.price_guard)

    const { asset } = read('scripts/testnet-perps.json')
    expect(DEFAULT_MARKET.asset).toEqual({ stellar: asset.Stellar })
    const feed = read('scripts/testnet-feeds.json').find((f: { asset: object }) => JSON.stringify(f.asset) === JSON.stringify(asset))
    expect(DEFAULT_MARKET.sources).toHaveLength(feed.sources.length)
    expect(DEFAULT_MARKET.toleranceBps).toBe(feed.max_dev_bps)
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
