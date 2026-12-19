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

import { DEFI_FEATURES, featureOfScreen, workingScreen } from '../defiFeatures'
import { DEFAULT_MARKET } from '../perpsMarkets'

describe('featureOfScreen', () => {
  it("names the feature a working screen belongs to, so the sidebar can light that feature's entry", () => {
    expect(featureOfScreen('/receive/other-chain')?.slug).toBe('cross-chain')
    expect(featureOfScreen('/perps')?.slug).toBe('perps')
    expect(featureOfScreen('/agent-limits')?.slug).toBe('agent-limits')
    expect(featureOfScreen('/yield')?.slug).toBe('yield')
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

describe('what Yield says', () => {
  const yieldFeature = DEFI_FEATURES.find((f) => f.slug === 'yield')!
  /** Everything its tile and its page say. */
  const words = () =>
    [
      yieldFeature.summary,
      ...yieldFeature.headline,
      yieldFeature.plan,
      yieldFeature.works?.now ?? '',
      ...yieldFeature.points.flatMap((p) => [p.title, p.text]),
    ].join(' ')

  it('works on testnet, and its tile opens the yield screen in every build', () => {
    expect(yieldFeature.status).toBe('testnet')
    expect(yieldFeature.works?.href).toBe('/yield')
    expect(yieldFeature.works?.label).toBe('Compare rates')
    expect(workingScreen(yieldFeature, false)).toBe('/yield')
    // It no longer sends people to Earn in its place.
    expect(yieldFeature.meanwhile).toBeUndefined()
  })

  it('says what is true today: one group of test USDC across two Blend pools and a DeFindex vault', () => {
    expect(yieldFeature.summary).toBe('Test USDC in two Blend pools and a DeFindex vault, side by side.')
    expect(yieldFeature.works?.now).toMatch(/^On testnet, one group: Blend’s test USDC in two Blend lending pools and a DeFindex vault/)
    expect(yieldFeature.points.map((p) => p.title)).toEqual([
      'Three places, by rate',
      'Labels with their reads',
      'A move is two transactions',
    ])
  })

  it('says a move is two transactions after one passkey approval, and that rates are estimates', () => {
    expect(yieldFeature.works?.now).toMatch(/A move is two transactions, approved with your passkey once\./)
    expect(yieldFeature.points[2].text).toMatch(/after one approval with your passkey/)
    expect(yieldFeature.points[0].text).toMatch(/Rates are estimates .*leave out BLND rewards\./)
  })

  it('states facts and never advises', () => {
    expect(yieldFeature.plan).toMatch(/never tells you where to put your money\.$/)
    expect(words()).not.toMatch(/\b(should|best|recommend\w*|optimal|ideal)\b/i)
  })

  it('says the passkey approves, never that it signs', () => {
    expect(words()).toMatch(/approved with your passkey/)
    expect(words()).not.toMatch(/sign(ed|s)? (by|with) (your|the) passkey/i)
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
