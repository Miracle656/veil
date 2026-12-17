import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
// @stellar/stellar-sdk needs these at module load; jsdom omits them.
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen } from '@testing-library/react'

import { GuardPanel } from '../perps/GuardPanel'
import { MarketBar } from '../perps/MarketBar'
import { OrderTicket } from '../perps/OrderTicket'
import { PositionsPanel } from '../perps/PositionsPanel'
import { PriceChart, type ChartLine } from '../perps/PriceChart'
import type { PerpsHolding, PerpsMarket } from '../../lib/perps'
import type { GuardInspection, GuardVerdict, ReadingState } from '../../lib/priceGuard'

const dollars = (price: number) => BigInt(Math.round(price * 1e6)) * 10n ** 8n
const usdc = (amount: number) => BigInt(Math.round(amount * 1e7))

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

function holding(id: bigint, entry: number, { pnl, equity, liquidatable }: { pnl: number; equity: bigint; liquidatable: boolean }): PerpsHolding {
  const position = { id, owner: 'G', long: true, collateral: usdc(2), size: usdc(20), entryPrice: dollars(entry), openedAt: NOW }
  const quote = { position, price: dollars(0.109), pnl: usdc(pnl), holdFee: 0n, closeFee: 0n, equity, liquidationPrice: dollars(entry * 0.91), liquidatable }
  return { position, quote }
}

const inspected = (verdict: GuardVerdict, states: ReadingState[], price: bigint | null = null): GuardInspection => ({
  verdict,
  price,
  timestamp: NOW,
  readings: states.map((state, i) => ({ source: ['Reflector', 'RedStone', 'Chainlink'][i], state, price: dollars(0.12), time: NOW })),
})

describe('MarketBar', () => {
  const oracles = (inspection: GuardInspection | null) => {
    const { unmount } = render(<MarketBar market={market} pending={false} inspection={inspection} guardPending={false} change={null} />)
    const text = screen.getByText('Oracles').nextElementSibling!.textContent
    unmount()
    return text
  }

  it('says why the guard gives no price, and nothing when it could not be read', () => {
    expect(oracles(inspected('Accepted', ['Fresh', 'Fresh', 'Outlier'], dollars(0.12)))).toBe('2 of 3 agree')
    expect(oracles(inspected('TooFewFreshFeeds', ['Fresh', 'Stale', 'Stale']))).toBe('Out of date')
    expect(oracles(inspected('FeedsDisagree', ['Fresh', 'Fresh', 'Fresh']))).toBe('Disagree')
    expect(oracles(null)).toBe('—')
  })
})

describe('GuardPanel', () => {
  it('claims no agreement it could not read', () => {
    render(<GuardPanel inspection={null} failed />)
    screen.getByText('The guard could not be read just now.')
    expect(screen.queryByText('Agreed')).toBeNull()
  })
})

describe('PositionsPanel', () => {
  const open = (holdings: PerpsHolding[]) =>
    render(
      <PositionsPanel
        tab="positions" onTab={jest.fn()} holdings={holdings} holdingsFailed={false} market={market} busy={null}
        onClose={jest.fn()} trades={null} tradesFailed={false} owner="G"
      />,
    )

  it('numbers each position, and names the ones that can be liquidated', () => {
    const losing = holding(14n, 0.115, { pnl: -1.04, equity: usdc(0.9), liquidatable: false })
    const { unmount } = open([holding(13n, 0.12, { pnl: -1.83, equity: usdc(0.1), liquidatable: true }), losing])
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent!.match(/#\d+/)![0])).toEqual(['#13', '#14'])
    expect(screen.getByRole('alert').textContent).toMatch(/^Position #13 has reached its liquidation price/)
    unmount()
    open([losing])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('never promises more than closing pays', () => {
    open([holding(13n, 0.11, { pnl: 0, equity: 12_374_999n, liquidatable: false })])
    expect(screen.getAllByRole('row')[1].textContent).toContain('$1.23')
    expect(document.body.textContent).not.toContain('$1.24')
  })
})

describe('OrderTicket', () => {
  it('never shows more than the account holds', () => {
    render(
      <OrderTicket
        side="long" onSide={jest.fn()} leverage={5} onLeverage={jest.fn()} amount="2" onAmount={jest.fn()} held={99_874_999n}
        heldPending={false} pending={false} onShare={jest.fn()} preview={null} price={null} sizeXlm={null} problem={null}
        busy={null} ready onOpen={jest.fn()} onTestUsdc={jest.fn()} testUsdcLabel="Get 10 test USDC"
      />,
    )
    expect(screen.getByText(/^Available/).textContent).toBe('Available 9.98 USDC')
  })
})

describe('PriceChart', () => {
  it('points up to a price above those shown, however far a nearer line stretched the range', () => {
    // jsdom lays nothing out: report a size once the chart asks for one.
    let report = () => {}
    globalThis.ResizeObserver = class {
      constructor(observed: ResizeObserverCallback) {
        report = () => observed([{ contentRect: { width: 700, height: 400 } } as ResizeObserverEntry], this as ResizeObserver)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const candles = [0.118, 0.1195, 0.121, 0.122].map((average, i) => ({
      time: i * 900_000, open: average, high: average, low: average, close: average, average, volume: 1, trades: 1,
    }))
    const line = (price: number, label: string): ChartLine => ({ price, label, tone: 'dim' })
    render(
      <PriceChart
        candles={candles} intervalMs={900_000} error={null} onRetry={jest.fn()}
        lines={[line(0.1243, 'Liq. #3'), line(0.1246, 'Liq. if opened'), line(0.08, 'Entry #2')]}
      />,
    )
    act(() => report())
    screen.getByText(/^↑ Liq\. if opened/)
    screen.getByText(/^↓ Entry #2/)
  })
})
