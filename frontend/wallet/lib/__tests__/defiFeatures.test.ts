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

import { TextDecoder, TextEncoder } from 'util'
// The Stellar SDK, which ../cctp loads, needs these as it loads, and jsdom lacks them.
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { MAINNET_MAX_DEPOSIT, MAINNET_MIN_DEPOSIT, STELLAR_UNITS_PER_CCTP_UNIT, formatStellarUsdc } from '../cctp'
import { MAINNET_SOURCE_CHAINS } from '../cctpChains'
import { CROSS_CHAIN_TRIED, DEFI_FEATURES, featureOfScreen, statusLabel, workingScreen } from '../defiFeatures'
import { DEFAULT_MARKET } from '../perpsMarkets'
import { depositLimits } from '../yield/open'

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

/** The features as they read with the line in lib/yield/openToAll.ts at `open`, whatever it is today. */
function withLine(open: boolean): typeof import('../defiFeatures') {
  let features!: typeof import('../defiFeatures')
  jest.isolateModules(() => {
    jest.doMock('../yield/openToAll', () => ({ MAINNET_OPEN_TO_ALL: open }))
    features = jest.requireActual('../defiFeatures')
  })
  jest.dontMock('../yield/openToAll')
  return features
}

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
    expect(yieldFeature.works?.label).toBe('Open Yield')
    expect(workingScreen(yieldFeature, false)).toBe('/yield')
    // It no longer sends people to Earn in its place.
    expect(yieldFeature.meanwhile).toBeUndefined()
  })

  it('says what is true today: one group of test USDC across Blend’s v2.1 pool and a DeFindex vault', () => {
    // The home screen and the menu show it on both networks.
    expect(yieldFeature.summary).toBe('Lend USDC and earn the interest borrowers pay.')
    expect(yieldFeature.works?.now).toMatch(/^On testnet, one group: Blend’s test USDC in Blend’s v2\.1 lending pool and a DeFindex vault/)
    expect(yieldFeature.works?.now).toContain('Money in Blend’s older test pool can be taken out or moved.')
    expect(yieldFeature.points.map((p) => p.title)).toEqual([
      'Two places, by rate',
      'Labels with their reads',
      'A move is two transactions',
    ])
  })

  it('says on mainnet what it lends through and that it can be lost, with no testnet words, open or closed', () => {
    for (const open of [true, false]) {
      const feature = withLine(open).defiFeature('yield')!
      const { plan, now, facts, points = [] } = feature.works!.mainnet!
      expect(facts.slice(1)).toEqual(['1 to 100 USDC at a time while it is new', 'Blend’s contracts, not Veil’s'])
      const said = [feature.summary, ...feature.headline, plan, now, ...facts, ...points.flatMap((p) => [p.title, p.text])].join(' ')
      expect(said).toMatch(/It can be lost/)
      expect(said).toMatch(/Veil does not hold your USDC or insure it/)
      expect(said).not.toMatch(/test|DeFindex|Spectra|vault|\b(should|best|recommend\w*)\b/i)
      const limits = depositLimits('mainnet')!
      expect(facts[1]).toContain(`${limits.least / 10_000_000n} to ${limits.most / 10_000_000n} USDC`)
    }
  })

  it('open to everyone, says so, and what was tried', () => {
    const features = withLine(true)
    const feature = features.defiFeature('yield')!
    const { now, facts, elsewhere } = feature.works!.mainnet!
    expect([facts[0], elsewhere]).toEqual(['Open on mainnet', 'Open on mainnet'])
    expect(feature.works?.now).toMatch(/Open on mainnet\.$/)
    expect(features.OPEN_ON_MAINNET).toBe('Cross-chain, Liquidity pools and Yield')
    expect(now).toBe(
      'It lends real USDC through Blend’s Fixed v2.1 pool. Veil tried it with real money on 22 December 2026: 1 USDC in, and ' +
        'out again. No larger amount has been tried.',
    )
    expect(features.statusLabel(feature, 'mainnet')).toBe('Live')
    expect(features.statusLabel(feature, 'testnet')).toBe('Testnet')
  })

  it('closed to the public, says so, what was tried, and that money can always come out', () => {
    const features = withLine(false)
    const feature = features.defiFeature('yield')!
    const { now, facts, elsewhere } = feature.works!.mainnet!
    expect([facts[0], elsewhere]).toEqual(['Closed on mainnet for now', 'Closed on mainnet for now'])
    expect(feature.works?.now).toMatch(/Closed on mainnet for now\.$/)
    expect(features.OPEN_ON_MAINNET).toBe('Cross-chain and Liquidity pools')
    expect(now).toBe(
      'It is closed to the public for now, so nothing can be put in. Veil tried it with real money on 22 December 2026: 1 USDC ' +
        'in, and out again. You can still take out what you have lent, with your passkey.',
    )
    expect(features.statusLabel(feature, 'mainnet')).toBe('Closed for now')
  })

  // Breaks: a screen that takes real USDC is marked as practice.
  it('marks each screen on mainnet with what is true there, as the list of what is open says', () => {
    for (const open of [true, false]) {
      const features = withLine(open)
      const marked = Object.fromEntries(features.DEFI_FEATURES.map((feature) => [feature.name, features.statusLabel(feature, 'mainnet')]))
      expect(marked).toEqual({
        Perps: 'Testnet only',
        'Cross-chain': 'Real USDC',
        'Liquidity pools': 'Live',
        Yield: open ? 'Live' : 'Closed for now',
        'Agent limits': 'Testnet only',
        Stocks: 'Not built yet',
      })
      for (const [name, label] of Object.entries(marked)) {
        expect([name, ['Live', 'Real USDC'].includes(label)]).toEqual([name, features.OPEN_ON_MAINNET.includes(name)])
      }
    }
    expect(DEFI_FEATURES.filter(({ works }) => works).map((feature) => statusLabel(feature, 'testnet'))).toEqual(Array(5).fill('Testnet'))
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

describe('what Cross-chain says', () => {
  const crossChain = DEFI_FEATURES.find((f) => f.slug === 'cross-chain')!
  /** CCTP's 6-decimal USDC units as text. */
  const usdc = (units: bigint) => formatStellarUsdc(units * STELLAR_UNITS_PER_CCTP_UNIT)

  it('works on testnet, and says of mainnet neither that it is live nor that it was tried', () => {
    expect(crossChain.status).toBe('testnet')
    expect(crossChain.works?.now).toBe(
      'On testnet, Base Sepolia is tested from end to end. Eight more test chains are offered and still to be ' +
        'tested. On mainnet, it is open only while Veil’s server delivers there.',
    )
  })

  it('says on mainnet how much, to whom and whether real money was tried, and names no chain that may be closed', () => {
    const { plan, now, facts } = crossChain.works!.mainnet!
    const [least, most] = [MAINNET_MIN_DEPOSIT, MAINNET_MAX_DEPOSIT].map(usdc)
    expect(facts).toEqual([`Real USDC, ${least} to ${most} at a time`, 'Only for Veil wallets', CROSS_CHAIN_TRIED])
    // Its last words say only what the facts have not said already.
    expect(now).toBe('It is open only while Veil’s server delivers there, and only from the chains shown as open above.')
    expect([plan, now, ...facts].join(' ')).not.toMatch(/testnet|test dollars|not built|Sepolia|Ethereum/i)
  })

  it('never says that the same amount arrives, as Circle takes a fee for Fast', () => {
    expect(crossChain.points[1].text).toBe(
      'Circle takes it off that chain and issues it on Stellar. Fast costs a small fee, Standard is free.',
    )
    expect(crossChain.points.map((p) => p.text).join(' ')).not.toMatch(/same amount/)
  })

  /** What it says of real money when these mainnet chains are the ones tried. */
  function triedWith(names: readonly string[]) {
    let said!: string
    jest.isolateModules(() => {
      jest.doMock('../cctpChains', () => ({
        MAINNET_SOURCE_CHAINS: MAINNET_SOURCE_CHAINS.map((chain) => ({ ...chain, tried: names.includes(chain.name) || undefined })),
      }))
      said = jest.requireActual('../defiFeatures').CROSS_CHAIN_TRIED
    })
    jest.dontMock('../cctpChains')
    return said
  }

  it('says real money was tried only for the chains a real transfer has come from', () => {
    expect(triedWith([])).toBe('Not yet tried with real money')
    expect(triedWith(['Base'])).toBe('Real transfers delivered from Base')
    expect(triedWith(['Base', 'Arbitrum'])).toBe('Real transfers delivered from Base and Arbitrum')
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
