import type { PerpsMarketInfo } from '../perpsMarkets'

// The perps markets the features are made from: the wallet's own, unless a test gives others.
const mockList: { markets?: readonly PerpsMarketInfo[] } = {}
jest.mock('../perpsMarkets', () => {
  const real = jest.requireActual('../perpsMarkets')
  return {
    ...real,
    get PERPS_MARKETS() {
      return mockList.markets ?? real.PERPS_MARKETS
    },
  }
})

import { DEFI_FEATURES, featureOfScreen } from '../defiFeatures'
import { DEFAULT_MARKET } from '../perpsMarkets'

describe('featureOfScreen', () => {
  it("names the feature a working screen belongs to, so the sidebar can light that feature's entry", () => {
    expect(featureOfScreen('/receive/other-chain')?.slug).toBe('cross-chain')
    expect(featureOfScreen('/perps')?.slug).toBe('perps')
    expect(featureOfScreen('/agent-limits')?.slug).toBe('agent-limits')
  })

  it('leaves every other screen alone, including the one a feature is opened from', () => {
    for (const path of ['/receive', '/dashboard', '/defi', '/defi/perps', '/']) expect(featureOfScreen(path)).toBeUndefined()
  })

  it('finds every working screen the list names', () => {
    const working = DEFI_FEATURES.filter((f) => f.works)
    expect(working.length).toBeGreaterThan(0)
    for (const feature of working) expect(featureOfScreen(feature.works!.href)?.slug).toBe(feature.slug)
  })
})

describe('what Perps says of its markets', () => {
  /** Perps as it would read with these markets listed. */
  function perpsWith(markets: readonly PerpsMarketInfo[]) {
    mockList.markets = markets
    try {
      let features!: typeof import('../defiFeatures')
      jest.isolateModules(() => {
        features = jest.requireActual('../defiFeatures')
      })
      return features.DEFI_FEATURES.find((f) => f.slug === 'perps')!
    } finally {
      mockList.markets = undefined
    }
  }
  /** A market made up for the words, from the XLM one. */
  const market = (code: string, change: Partial<PerpsMarketInfo> = {}): PerpsMarketInfo => ({
    ...DEFAULT_MARKET,
    slug: code.toLowerCase(),
    code,
    ...change,
  })

  it('speaks of XLM alone while it is the only market', () => {
    const perps = perpsWith([DEFAULT_MARKET])
    expect(perps.headline).toEqual(['Go long or short', 'on XLM *'])
    expect(perps.points.map((p) => p.title)).toEqual([
      'Long or short, 1x to 10x',
      'One price from three oracles',
      'Your passkey approves each trade',
    ])
    expect(perps.points[1].text).toMatch(/no two agree within 1\.5%, nothing trades\.$/)
  })

  it('speaks of every market once there are more, each with its own numbers', () => {
    const perps = perpsWith([
      market('XLM'),
      market('BTC', { toleranceBps: 100, maxLeverage: 20, sources: ['Reflector', 'RedStone'] }),
      market('ETH', { toleranceBps: 100, maxLeverage: 20 }),
    ])
    expect(perps.headline).toEqual(['Go long or short', 'on XLM, BTC and ETH'])
    expect(perps.points[0].title).toBe('Long or short, 1x to 10x for XLM and 20x for BTC and ETH')
    expect(perps.points[1].title).toBe('One price from two or three oracles')
    expect(perps.points[1].text).toMatch(/no two agree within 1\.5% for XLM and 1% for BTC and ETH, nothing trades\.$/)
    expect(perps.works?.now).toMatch(/^On testnet, you can trade XLM, BTC and ETH in dollars/)
  })
})
