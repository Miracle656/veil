/** The DeFi tour's words and what they point at (lib/defiTour.ts). Its behaviour is in components/__tests__/DefiTour.test.tsx. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

import { MAINNET_MAX_DEPOSIT, MAINNET_MIN_DEPOSIT } from '../cctp'
import { DEFI_FEATURES, statusLabel } from '../defiFeatures'
import { tourEnd, tourStops, type TourFacts } from '../defiTour'
import { TOUR_PLACES, type TourPlace } from '../defiTourState'
import { TEST_USDC_FOR_PERPS } from '../perps'
import { PERPS_MARKETS } from '../perpsMarkets'
import type { PoolAccount } from '../pools/account'
import { SHARE_LINE_LOCKS, xlmForPutIn } from '../pools/checks'
import type { Pool } from '../pools/list'
import { depositLimits } from '../yield/open'

const app = join(__dirname, '../..')
const code = (...files: string[]) => files.map((file) => readFileSync(join(app, file), 'utf8')).join('\n')

const testnet: TourFacts = { network: 'testnet', yieldOpen: true, agentLimits: true }
const mainnet: TourFacts = { network: 'mainnet', yieldOpen: false, agentLimits: true }
const mainnetOpen: TourFacts = { ...mainnet, yieldOpen: true }
const everywhere = [testnet, mainnet, mainnetOpen]
const places = Object.keys(TOUR_PLACES) as TourPlace[]
const textOf = (place: TourPlace, facts: TourFacts, title: string) => tourStops(place, facts).find((stop) => stop.title === title)?.text ?? ''

/** The files that draw each place. */
const PAGE: Record<TourPlace, string[]> = {
  home: ['components/ModeSwitch.tsx', 'components/DefiTiles.tsx', 'components/tour/ShowAround.tsx', 'components/TestnetMark.tsx'],
  'cross-chain': ['app/receive/other-chain/page.tsx'],
  pools: ['app/pools/page.tsx', 'components/pools/PoolList.tsx', 'components/pools/PoolTicket.tsx'],
  yield: ['app/yield/page.tsx', 'components/yield/PlaceList.tsx', 'components/yield/YieldTicket.tsx', 'components/yield/LendTicket.tsx', 'components/defi/TryTestnet.tsx', 'components/TestnetMark.tsx'],
  perps: ['app/perps/page.tsx', 'components/perps/OrderTicket.tsx', 'components/perps/PositionsPanel.tsx', 'components/defi/TryTestnet.tsx', 'components/TestnetMark.tsx'],
  'agent-limits': ['components/agentLimits/AgentBar.tsx', 'components/agentLimits/AllowPanel.tsx', 'components/agentLimits/Setup.tsx'],
}

describe.each(places)('the tour of %s', (place) => {
  // Breaks: a part of the page is renamed or taken out, and its stop silently goes.
  it('points only at things its page draws', () => {
    const source = code(...PAGE[place])
    // Home's rows are named after the DeFi screens.
    const rows = place === 'home' ? DEFI_FEATURES.map(({ slug }) => `defi-${slug}`) : []
    if (place === 'home') expect(source).toContain('data-tour={`defi-${feature.slug}`}')
    for (const facts of everywhere) {
      const end = tourEnd(place, facts)
      for (const name of [...tourStops(place, facts), ...(end ? [end] : [])].flatMap(({ at }) => at)) {
        const drawn = new RegExp(`data-tour=(?:"${name}"|\\{[^}]*'${name}'[^}]*\\})`).test(source)
        expect([name, drawn || rows.includes(name)]).toEqual([name, true])
      }
    }
  })

  it('has its button on the page', () => {
    const source = code(...PAGE[place])
    expect(source).toContain(place === 'home' ? '<ShowAround place="home"' : `<ShowAround place="${place}" />`)
  })

  it('says each thing in a few calm words, with no advice and no yearly rate', () => {
    for (const facts of everywhere) {
      const end = tourEnd(place, facts)
      for (const { title, text } of [...tourStops(place, facts), ...(end ? [end] : [])]) {
        expect(text.length).toBeLessThanOrEqual(230)
        expect(`${title} ${text}`).not.toMatch(/\b(safe|safely|secure|best|easy|guarantee\w*|should|recommend\w*|APY|APR|risk-free)\b|% a year|colour|try=/i)
      }
    }
  })
})

describe('what the main tour says', () => {
  it('goes from the switch through what there is to do, and leaves out what is not built', () => {
    expect(tourStops('home', mainnet).map(({ at }) => at[0])).toEqual([
      'mode-switch',
      'defi-cross-chain',
      'defi-pools',
      'defi-yield',
      'defi-perps',
      'defi-agent-limits',
    ])
    // A build without the test wallet has no such page.
    expect(tourStops('home', { ...mainnet, agentLimits: false }).map(({ at }) => at[0])).not.toContain('defi-agent-limits')
  })

  // Breaks: somebody on mainnet is told they can trade perps, or put money into Yield, with real money.
  it('is true on mainnet', () => {
    expect(textOf('home', mainnet, 'Up or down')).toMatch(/^Testnet only/)
    expect(textOf('home', mainnet, 'Limit an agent')).toMatch(/^Testnet only/)
    expect(textOf('home', mainnet, 'Lend your dollars')).toMatch(/^Closed for now/)
    expect(textOf('home', mainnetOpen, 'Lend your dollars')).not.toMatch(/closed/i)
    expect(textOf('home', mainnet, 'Fill a pool')).toContain('You can get back less than you put in')
    expect(textOf('home', mainnet, 'Bring dollars in')).toContain('It is not always open')
  })

  it('says on testnet that the money has no value', () => {
    for (const title of ['Bring dollars in', 'Lend your dollars', 'Up or down']) expect(textOf('home', testnet, title)).toMatch(/no value|any value/)
    expect(textOf('home', testnet, 'Fill a pool')).toContain('all test money')
  })

  // Breaks: the splash marks a screen as practice, and the tour that follows it speaks of real money there, or the other way round.
  it('agrees with the splash before it about what is real', () => {
    const TITLE: Record<string, string> = { 'cross-chain': 'Bring dollars in', pools: 'Fill a pool', yield: 'Lend your dollars', perps: 'Up or down', 'agent-limits': 'Limit an agent' }
    for (const feature of DEFI_FEATURES.filter(({ works }) => works)) {
      const practice = statusLabel(feature, 'mainnet') === 'Testnet only'
      expect([feature.slug, /^Testnet only/.test(textOf('home', mainnet, TITLE[feature.slug]))]).toEqual([feature.slug, practice])
    }
  })

  // Breaks: gold on gold. Nobody can tell the wallet from the tour.
  it('never puts a gold card beside the gold DeFi block', () => {
    for (const facts of everywhere) {
      const [first, ...rest] = [...tourStops('home', facts), tourEnd('home', facts)!]
      expect(first.at).toEqual(['mode-switch'])
      expect(rest.map(({ ground }) => ground)).not.toContain('gold')
    }
  })

  it('ends with places that are open on the network, and that exist', () => {
    const choices = (facts: TourFacts) => tourEnd('home', facts)!.groups.flatMap((group) => group.choices)
    const hrefs = (facts: TourFacts) => choices(facts).map(({ href }) => href)
    expect(hrefs(mainnet)).toEqual(['/receive/other-chain', '/pools', '/perps', '/yield', '/agent-limits'])
    expect(hrefs(mainnetOpen)).toEqual(['/receive/other-chain', '/pools', '/yield', '/perps', '/agent-limits'])
    expect(hrefs(testnet)).toEqual(['/pools', '/yield', '/perps', '/agent-limits'])
    expect(hrefs({ ...mainnet, agentLimits: false })).toEqual(['/receive/other-chain', '/pools', '/perps', '/yield'])
    expect(tourEnd('home', mainnet)!.groups.map(({ name }) => name)).toEqual(['With real money', 'With test money'])
    // Breaks: a page that works only on testnet is opened on mainnet, or real money's page takes somebody off mainnet.
    const switching = (facts: TourFacts) => choices(facts).flatMap(({ href, switches }) => (switches ? [href] : []))
    expect([mainnet, mainnetOpen, testnet].map(switching)).toEqual([['/perps', '/yield'], ['/perps'], []])
    for (const href of new Set(everywhere.flatMap(hrefs))) expect(existsSync(join(app, 'app', href, 'page.tsx'))).toBe(true)
  })
})

describe('what a page’s tour says', () => {
  it('names the limits the code has', () => {
    const range = `${MAINNET_MIN_DEPOSIT / 1_000_000n} to ${MAINNET_MAX_DEPOSIT / 1_000_000n}`
    expect(textOf('home', mainnet, 'Bring dollars in')).toContain(`${range} USDC at a time`)
    expect(textOf('cross-chain', mainnet, 'Type an amount')).toContain(`${range} at a time`)
    const { least, most } = depositLimits('mainnet')!
    const lend = `${least / 10_000_000n} to ${most / 10_000_000n}`
    expect(textOf('home', mainnetOpen, 'Lend your dollars')).toContain(`${lend} at a time`)
    expect(textOf('yield', mainnetOpen, 'Put some in')).toContain(`Type ${lend} USDC`)
    const usdc = { a: { token: { issuer: null } }, b: { token: { issuer: 'G', key: 'USDC' } } }
    const aqua = { a: { token: { issuer: 'G', key: 'USDC' } }, b: { token: { issuer: 'G', key: 'AQUA' } } }
    const locks = (pool: unknown, tokens: object) => Number(xlmForPutIn(pool as Pool, { tokens, lines: [] as string[] } as unknown as PoolAccount, 0n).locks) / 1e7
    expect(textOf('pools', mainnet, 'What you need')).toContain(`locks ${locks(usdc, { USDC: 1n })} to ${locks(aqua, {})} XLM: still yours`)
    expect(textOf('pools', mainnet, 'Getting it back')).toContain(`Take out everything, and the pool’s ${Number(SHARE_LINE_LOCKS) / 1e7} XLM comes back too.`)
    expect(textOf('perps', testnet, 'What you put in')).toContain(`Get ${TEST_USDC_FOR_PERPS} test USDC`)
    for (const { code: asset, name } of PERPS_MARKETS) expect(textOf('perps', testnet, 'Up or down')).toMatch(new RegExp(`${asset}|${name}`))
  })

  it('has one stop for Perps on mainnet, which has no ticket there, and three for Yield while it is closed', () => {
    expect(tourStops('perps', mainnet).map(({ title }) => title)).toEqual(['Testnet only'])
    expect(tourStops('yield', mainnet).map(({ title }) => title)).toEqual(['Where it goes', 'Closed for now', 'Try it out'])
    expect(tourStops('yield', mainnetOpen)).toHaveLength(3)
  })

  // Breaks: somebody brings USDC in, opens the pools, reads "You have 0" and thinks the money is gone.
  it('says what the spending account is where it first names it', () => {
    for (const facts of everywhere) {
      for (const place of places) {
        const first = tourStops(place, facts).find(({ text }) => text.includes('spending account'))
        if (first) expect([place, first.text]).toEqual([place, expect.stringMatching(/your spending account, the part of your wallet that/)])
      }
    }
    expect(textOf('cross-chain', mainnet, 'Where it lands')).toContain('wallet address')
  })

  it('says what XLM is, and that a pool needs some', () => {
    expect(textOf('home', mainnet, 'Fill a pool')).toContain('XLM, Stellar’s own coin')
    expect(textOf('pools', mainnet, 'What you need')).toMatch(/^Both tokens.* You also need XLM, Stellar’s own coin/)
  })

  it('says what stops somebody with USDC elsewhere', () => {
    expect(textOf('cross-chain', mainnet, 'Type an amount')).toContain('not from an exchange account')
    expect(textOf('cross-chain', mainnet, 'What it costs')).toMatch(/own coin, such as ETH on Base, or you cannot send/)
  })

  // Breaks: "tap Take out" while no such button is on the page.
  it('points at the empty ticket where Take out will be, until a pool is chosen', () => {
    const back = tourStops('pools', mainnet).find(({ title }) => title === 'Getting it back')!
    expect(back.at).toEqual(['pools-action', 'pools-none'])
    expect(back.text).toMatch(/^Once you choose a pool/)
  })

  // Breaks: the tour names a button the page does not have, or sends somebody to Settings for what is one press away.
  it('points on mainnet at the way to testnet, and on testnet at the way back', () => {
    for (const place of ['perps', 'yield'] as const) {
      const [there] = tourStops(place, mainnet).slice(-1)
      expect(there.at).toEqual(['try-testnet'])
      expect(there.text).toMatch(/^“Try it with test money” switches Veil to testnet.*come back to this page.*stays on mainnet/)
      expect(tourStops(place, testnet).slice(-1)[0].at).toEqual(['testnet-mark'])
    }
    expect(code('components/defi/TryTestnet.tsx')).toContain('Try it with test money')
    expect(code('components/TestnetMark.tsx')).toMatch(/data-tour="testnet-mark" onClick=\{\(\) => setActiveNetwork\('mainnet'\)\}/)
    expect(tourStops('home', testnet).some(({ at }) => at[0] === 'testnet-mark')).toBe(true)
    // Yield open on mainnet needs no such button, and no page on mainnet has the mark.
    for (const facts of [mainnet, mainnetOpen]) for (const place of places) expect(tourStops(place, facts).flatMap(({ at }) => at)).not.toContain('testnet-mark')
    for (const facts of everywhere) for (const place of places) for (const { text } of tourStops(place, facts)) expect(text).not.toMatch(/Settings|About/)
  })
})
