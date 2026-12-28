import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
// @stellar/stellar-sdk needs these at module load; jsdom omits them.
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: async () => false }))

import { GuardPanel } from '../perps/GuardPanel'
import { MarketBar } from '../perps/MarketBar'
import { OrderTicket } from '../perps/OrderTicket'
import { PositionsPanel, closingKey, type HeldPosition } from '../perps/PositionsPanel'
import { PriceChart, type ChartLine } from '../perps/PriceChart'
import { previewOpen, type PerpsMarket } from '../../lib/perps'
import { DEFAULT_MARKET, type PerpsMarketInfo } from '../../lib/perpsMarkets'
import type { GuardInspection, GuardVerdict, ReadingState } from '../../lib/priceGuard'

const dollars = (price: number) => BigInt(Math.round(price * 1e6)) * 10n ** 8n
const usdc = (amount: number) => BigInt(Math.round(amount * 1e7))

const XLM = DEFAULT_MARKET
/** A market priced in the tens of thousands, whatever the wallet lists. */
const BTC: PerpsMarketInfo = {
  ...XLM,
  slug: 'btc',
  code: 'BTC',
  name: 'Bitcoin',
  digits: 2,
  chart: { source: 'reflector', asset: 'BTC' },
}

const market: PerpsMarket = {
  guard: 'C',
  asset: 'C',
  token: 'C',
  config: { maxLeverage: 10, feeBps: 10n, holdBpsPerDay: 3n, maintBps: 100n, liqFeeBps: 20n, minCollateral: 1_000_000n, maxPositions: 10 },
  pool: usdc(300),
  reserved: 0n,
  collateral: 0n,
  longSize: 0n,
  shortSize: 0n,
  price: dollars(0.109),
}

const NOW = 1_765_900_000

function held(
  id: bigint,
  entry: number,
  { pnl, equity, liquidatable }: { pnl: number; equity: bigint; liquidatable: boolean },
  info = XLM,
): HeldPosition {
  const position = { id, owner: 'G', long: true, collateral: usdc(2), size: usdc(20), entryPrice: dollars(entry), openedAt: NOW }
  const quote = { position, price: dollars(0.109), pnl: usdc(pnl), holdFee: 0n, closeFee: 0n, equity, liquidationPrice: dollars(entry * 0.91), liquidatable }
  return { position, quote, info, market }
}
const level = { pnl: 0, equity: usdc(1.9), liquidatable: false }

const inspected = (verdict: GuardVerdict, states: ReadingState[], price: bigint | null = null): GuardInspection => ({
  verdict,
  price,
  timestamp: NOW,
  readings: states.map((state, i) => ({ source: XLM.sources[i], state, price: dollars(0.12), time: NOW })),
})

describe('MarketBar', () => {
  const bar = (props: Partial<React.ComponentProps<typeof MarketBar>> = {}) =>
    render(
      <MarketBar
        info={XLM} onChoose={jest.fn()} market={market} pending={false} inspection={null} guardPending={false} change={null} {...props}
      />,
    )
  const oracles = (inspection: GuardInspection | null) => {
    const { unmount } = bar({ inspection })
    const text = screen.getByText('Oracles').nextElementSibling!.textContent
    unmount()
    return text
  }

  it('says how many oracles agree, and claims nothing when they could not be read', () => {
    expect(oracles(inspected('Accepted', ['Fresh', 'Fresh', 'Outlier'], dollars(0.12)))).toBe('2 of 3 agree')
    expect(oracles(inspected('TooFewFreshFeeds', ['Fresh', 'Stale', 'Missing']))).toBe('Paused')
    expect(oracles(inspected('FeedsDisagree', ['Fresh', 'Fresh', 'Fresh']))).toBe('Paused')
    expect(oracles(null)).toBe('—')
  })

  it('names the market, and opens the list of them', () => {
    const onChoose = jest.fn()
    bar({ info: BTC, onChoose, market: { ...market, price: dollars(45_763.56) }, change: -1.2 })
    const name = screen.getByRole('button', { name: /^BTC-USD/ })
    expect(screen.getByRole('heading', { level: 1 }).contains(name)).toBe(true)
    screen.getByText('$45,763.56')
    screen.getByText('-1.20% in 24 hours')
    fireEvent.click(name)
    expect(onChoose).toHaveBeenCalledTimes(1)
  })

  it('tells a market without an agreed price from one that was not read', () => {
    const { unmount } = bar({ market: { ...market, price: null } })
    screen.getByText('Paused')
    unmount()
    bar({ market: null })
    expect(screen.queryByText('Paused')).toBeNull()
  })
})

describe('GuardPanel', () => {
  it('claims no agreement it could not read', () => {
    render(<GuardPanel info={XLM} inspection={null} failed />)
    screen.getByText('The guard could not be read just now.')
    expect(screen.queryByText('Agreed')).toBeNull()
  })

  it('says why nothing trades when the oracles do not agree', () => {
    render(<GuardPanel info={XLM} inspection={inspected('FeedsDisagree', ['Fresh', 'Outlier', 'Outlier'])} failed={false} />)
    screen.getByText('The oracles disagree, so nothing trades until they agree again.')
    expect(screen.getAllByText('Outlier')).toHaveLength(2)
    screen.getByText(/agree within 1\.5%\.$/)
  })

  it('gives each market its own tolerance', () => {
    render(<GuardPanel info={{ ...BTC, toleranceBps: 100 }} inspection={null} failed={false} />)
    screen.getByText(/agree within 1%\.$/)
  })
})

describe('PositionsPanel', () => {
  const open = (positions: HeldPosition[], props: Partial<React.ComponentProps<typeof PositionsPanel>> = {}) =>
    render(
      <PositionsPanel
        info={XLM} tab="positions" onTab={jest.fn()} positions={positions} positionsPending={false} positionsUnread={[]}
        market={market} busy={null} onClose={jest.fn()} onMarket={jest.fn()} trades={null} tradesFailed={false} owner="G" {...props}
      />,
    )

  /** Each position is one item of the list. */
  const rows = () => screen.getAllByRole('listitem')

  it('numbers each position, and names the ones that can be liquidated', () => {
    const losing = held(14n, 0.115, { pnl: -1.04, equity: usdc(0.9), liquidatable: false })
    const { unmount } = open([held(13n, 0.12, { pnl: -1.83, equity: usdc(0.1), liquidatable: true }), losing])
    expect(rows().map((row) => row.textContent!.match(/#\d+/)![0])).toEqual(['#13', '#14'])
    expect(screen.getByRole('alert').textContent).toMatch(/^XLM-USD #13 has reached its liquidation price/)
    unmount()
    open([losing])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('never promises more than closing pays', () => {
    open([held(13n, 0.11, { pnl: 0, equity: 12_374_999n, liquidatable: false })])
    expect(rows()[0].textContent).toContain('$1.23')
    expect(document.body.textContent).not.toContain('$1.24')
  })

  it('keeps positions with the same number in two markets apart', () => {
    const onClose = jest.fn()
    const both = [held(1n, 0.11, level), held(1n, 45_000, level, BTC)]
    const { unmount } = open(both, { onClose })
    expect(rows()[1].textContent).toContain('$45,000.00')
    fireEvent.click(screen.getByRole('button', { name: 'Close BTC-USD position 1' }))
    expect(onClose).toHaveBeenCalledWith(both[1])
    unmount()

    open(both, { busy: closingKey(BTC, 1n) })
    const closing = (pair: string) => screen.getByRole('button', { name: `Close ${pair} position 1` }).textContent
    expect([closing('XLM-USD'), closing('BTC-USD')]).toEqual(['Close', 'Closing…'])
  })

  it('says the market of each position, with every figure under its name', () => {
    const onMarket = jest.fn()
    const losing = { pnl: -0.5, equity: usdc(1.4), liquidatable: false }
    open([held(1n, 0.11, level), held(2n, 45_000, losing, BTC)], { onMarket })
    const [xlm, btc] = rows()
    within(xlm).getByRole('button', { name: 'Show the XLM-USD market' })
    fireEvent.click(within(btc).getByRole('button', { name: 'Show the BTC-USD market' }))
    expect(onMarket).toHaveBeenCalledWith(BTC)

    const figure = (name: string) => within(btc).getByText(name).nextElementSibling!.textContent
    expect(['Size', 'Entry', 'Liq. price', 'Margin', 'Mark', 'Close pays'].map(figure)).toEqual([
      '$20.00',
      '$45,000.00',
      '$40,950.00',
      '$2.00',
      '$0.11',
      '$1.40',
    ])
    within(btc).getByText('-$0.50 (-25.0%)')
    within(btc).getByText('Long 10x')
    within(btc).getByRole('button', { name: 'Close BTC-USD position 2' })
  })

  it('does not take positions it could not read for none', () => {
    const { unmount } = open([])
    screen.getByText(/^No open positions/)
    unmount()
    open([], { positionsUnread: [XLM] })
    expect(screen.queryByText(/^No open positions/)).toBeNull()
    screen.getByText('Your XLM positions could not be read.')
  })

  it('says which market could not be read, and still lists the positions of the others', () => {
    open([held(3n, 0.11, level)], { positionsUnread: [BTC] })
    expect(rows()).toHaveLength(1)
    screen.getByRole('button', { name: 'Close XLM-USD position 3' })
    screen.getByText('Your BTC positions could not be read.')
    expect(screen.queryByText(/^No open positions/)).toBeNull()
  })

  it('says there are none only once every market has answered', () => {
    const { unmount } = open([], { positionsPending: true })
    expect(screen.queryByText(/^No open positions/)).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Loading')
    unmount()

    open([], { positionsPending: true, positionsUnread: [BTC] })
    expect(screen.queryByText(/^No open positions/)).toBeNull()
    screen.getByText('Your BTC positions could not be read.')
    cleanup()

    // One market's positions, while another's are still being read.
    open([held(3n, 0.11, level)], { positionsPending: true })
    expect(rows()).toHaveLength(1)
    expect(screen.getByRole('status').textContent).toBe('Loading')
  })
})

describe('OrderTicket', () => {
  const ticket = (props: Partial<React.ComponentProps<typeof OrderTicket>> = {}) =>
    render(
      <OrderTicket
        info={XLM} side="long" onSide={jest.fn()} leverage={5} onLeverage={jest.fn()} amount="2" onAmount={jest.fn()}
        held={99_874_999n} heldPending={false} pending={false} onShare={jest.fn()} preview={null} price={null} problem={null}
        busy={null} ready onOpen={jest.fn()} onTestUsdc={jest.fn()} testUsdcLabel="Get 10 test USDC" {...props}
      />,
    )

  it('never shows more than the account holds', () => {
    ticket()
    expect(screen.getByText(/USDC to spend$/).textContent).toBe('9.98 USDC to spend')
  })

  it('gives the size in the asset to four digits that matter, however dear it is', () => {
    const size = (price: number, info: PerpsMarketInfo) => {
      const at = dollars(price)
      const { unmount } = ticket({ info, price: at, preview: previewOpen(market.config, usdc(2), 5, true, at) })
      const text = screen.getByText(/^≈/).textContent
      unmount()
      return text
    }
    expect(size(0.12, XLM)).toMatch(/^≈ \d\d\.\d\d XLM$/)
    expect(size(45_763.56, BTC)).toMatch(/^≈ 0\.000\d{4} BTC$/)
  })

  it('offers leverage up to what the market allows, and no more', () => {
    const choices = (props: Partial<React.ComponentProps<typeof OrderTicket>>) => {
      const { unmount } = ticket(props)
      const offered = within(screen.getByRole('radiogroup', { name: 'Leverage' }))
        .getAllByRole('radio')
        .map((r) => r.textContent)
      unmount()
      return offered
    }
    // Its listing until its contract has been read, then the contract's own config.
    expect(choices({})).toEqual(['1x', '2x', '3x', '5x', '10x'])
    expect(choices({ info: { ...BTC, maxLeverage: 3 } })).toEqual(['1x', '2x', '3x'])
    expect(choices({ maxLeverage: 20 })).toEqual(['1x', '2x', '3x', '5x', '10x', '20x'])
    expect(choices({ maxLeverage: 4 })).toEqual(['1x', '2x', '3x', '4x'])
  })

  it('offers test USDC only to an account that has too little for the trade', () => {
    const at = dollars(0.12)
    const preview = previewOpen(market.config, usdc(2), 5, true, at)
    const { unmount } = ticket({ price: at, preview })
    expect(screen.queryByRole('button', { name: 'Get 10 test USDC' })).toBeNull()
    unmount()
    ticket({ price: at, preview, held: usdc(1) })
    screen.getByRole('button', { name: 'Get 10 test USDC' })
  })
})

describe('PriceChart', () => {
  /** jsdom lays nothing out: gives the chart its size once it asks for one. */
  function draw(info: PerpsMarketInfo, averages: number[], lines: ChartLine[]) {
    let report = () => {}
    globalThis.ResizeObserver = class {
      constructor(observed: ResizeObserverCallback) {
        report = () => observed([{ contentRect: { width: 700, height: 400 } } as ResizeObserverEntry], this as ResizeObserver)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    // Reflector publishes prices without volume; Stellar's exchange has both.
    const volume = info.chart.source === 'reflector' ? null : 1
    const points = averages.map((average, i) => ({ time: i * 900_000, average, volume, trades: volume }))
    render(<PriceChart market={info} points={points} intervalMs={900_000} error={null} onRetry={jest.fn()} lines={lines} />)
    act(() => report())
  }
  /** The volume bars: unrounded rectangles, unlike the price chips. */
  const bars = () => [...document.querySelectorAll('svg rect')].filter((r) => !r.hasAttribute('rx'))
  const line = (price: number, label: string): ChartLine => ({ price, label, tone: 'dim' })

  it('points up to a price above those shown, however far a nearer line stretched the range', () => {
    draw(XLM, [0.118, 0.1195, 0.121, 0.122], [line(0.1243, 'Liq. #3'), line(0.1246, 'Liq. if opened'), line(0.08, 'Entry #2')])
    screen.getByText(/^↑ Liq\. if opened/)
    screen.getByText(/^↓ Entry #2/)
  })

  it('writes the prices of a dear asset in full, and gives them the room', () => {
    draw(BTC, [45_600, 45_700, 45_800, 45_750], [line(45_763.56, 'Guard price'), line(39_000, 'Liq. #1')])
    const chart = screen.getByRole('img', { name: /^BTC’s average price on major exchanges, from Reflector over 4 periods, latest 45,750\.00 US dollars$/ })
    const price = [...chart.querySelectorAll('text')].find((t) => t.textContent === '45,763.56')!
    // The axis begins 10px before its text: nine characters need more than the usual 72px.
    expect(700 - Number(price.getAttribute('x')) + 10).toBeGreaterThan(80)
    screen.getByText('↓ Liq. #1 39,000.00')
  })

  it('draws volume where the source has it, and gives the line the room where it has none', () => {
    draw(XLM, [0.118, 0.1195, 0.121, 0.122], [])
    expect(bars()).toHaveLength(4)
    expect(document.body.textContent).toContain('Vol 1 XLM')
    cleanup()
    draw(BTC, [45_600, 45_700, 45_800, 45_750], [])
    expect(bars()).toHaveLength(0)
    expect(document.body.textContent).not.toContain('Vol')
    expect(document.body.textContent).not.toContain('trades')
  })
})
