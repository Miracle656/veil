/** The DeFi pages' live perps figures: read, being read, and not to be had. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const mockMarket = jest.fn()
const mockPrices = jest.fn()
const mockChange = jest.fn()
const mockGuard = jest.fn()
jest.mock('../../lib/perps', () => ({ ...jest.requireActual('../../lib/perps'), readMarket: () => mockMarket() }))
jest.mock('../../lib/perpsMarketData', () => ({
  ...jest.requireActual('../../lib/perpsMarketData'),
  readPrices: () => mockPrices(),
  readDayChange: () => mockChange(),
}))
jest.mock('../../lib/priceGuard', () => ({ ...jest.requireActual('../../lib/priceGuard'), readGuardInspection: () => mockGuard() }))

import { NotListedError, type PerpsMarket } from '../../lib/perps'
import type { PricePoint } from '../../lib/perpsMarketData'

const market = {
  config: { maxLeverage: 10, feeBps: 10n, holdBpsPerDay: 3n, maintBps: 100n, liqFeeBps: 20n, minCollateral: 1_000_000n, maxPositions: 10 },
  pool: 3_000_520_014n,
  price: 12_000_000_000_000n,
} as PerpsMarket
const never = () => new Promise(() => {})

/** A day of 15-minute prices. */
const prices = (): PricePoint[] =>
  Array.from({ length: 96 }, (_, i) => ({ time: Date.now() - (96 - i) * 900_000, average: 0.1 + i / 10_000, volume: 1, trades: 1 }))

/** A first visit each time, since the module keeps what it last read. It shares this file's React. */
function showcase({ sayLine = false } = {}) {
  let parts!: typeof import('../defi/PerpsShowcase')
  jest.isolateModules(() => {
    jest.doMock('react', () => React)
    parts = jest.requireActual('../defi/PerpsShowcase')
  })
  const { PerpsLiveProvider, PerpsPanel, PerpsTryout, PerpsFees } = parts
  return render(
    <PerpsLiveProvider>
      <PerpsPanel title="Perps" text="Go long or short." sayLine={sayLine} />
      <PerpsTryout />
      <PerpsFees />
    </PerpsLiveProvider>,
  )
}
const pending = (within: Element) => within.querySelectorAll('.skeleton, .veil-pending').length
const panel = () => screen.getByRole('region', { name: 'Perps' })
const tryout = () => screen.getByRole('region', { name: 'Try one before you open it' })

beforeEach(() => {
  mockMarket.mockReset().mockImplementation(never)
  mockPrices.mockReset().mockImplementation(never)
  mockChange.mockReset().mockImplementation(never)
  mockGuard.mockReset().mockImplementation(never)
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

describe('the perps showcase', () => {
  it('holds the place of each figure until it is read', async () => {
    mockMarket.mockResolvedValue(market)
    showcase()
    expect(pending(panel())).toBe(2)
    await waitFor(() => expect(panel().textContent).toContain('$0.12000'))
    expect(panel().textContent).toContain('$300.05 in the pool')
    expect(pending(panel())).toBe(0)
    // The prices of the day have not come, and the change is not guessed.
    expect(panel().textContent).not.toContain('in 24 hours')
  })

  it('gives the day’s change once it is read, and draws the day', async () => {
    mockChange.mockResolvedValue(10)
    mockPrices.mockResolvedValue(prices())
    showcase()
    await waitFor(() => expect(panel().textContent).toContain('+10.00% in 24 hours'))
  })

  it('says nothing of the day’s change when it is not known', async () => {
    mockMarket.mockResolvedValue(market)
    mockChange.mockResolvedValue(null)
    showcase()
    await waitFor(() => expect(panel().textContent).toContain('$300.05 in the pool'))
    expect(panel().textContent).not.toContain('in 24 hours')
  })

  it('says a market is paused when the oracles give no price, and works nothing out from it', async () => {
    mockMarket.mockResolvedValue({ ...market, price: null })
    showcase()
    await waitFor(() => expect(panel().textContent).toContain('Paused'))
    expect(tryout().textContent).not.toContain('%')
    expect(pending(tryout())).toBe(0)
  })

  it('gives up on an answer that never comes, with a dash', async () => {
    jest.useFakeTimers()
    try {
      showcase()
      expect(pending(panel())).toBe(2)
      await act(async () => { await jest.advanceTimersByTimeAsync(20_000) })
      expect(pending(document.body)).toBe(0)
      expect(panel().textContent).toContain('—')
    } finally {
      jest.useRealTimers()
    }
  })

  it('works out the trade being tried, for either side', async () => {
    mockMarket.mockResolvedValue(market)
    showcase()
    // 5x leaves the price about a fifth less the fees and the 1% kept back.
    await waitFor(() => expect(tryout().textContent).toMatch(/1\d\.\d%is how far the price can fall/))
    fireEvent.click(screen.getByRole('radio', { name: 'Short' }))
    fireEvent.click(screen.getByRole('radio', { name: '10x' }))
    expect(tryout().textContent).toContain('A 10x short on XLM with 2 USDC, at the price now')
    expect(tryout().textContent).toMatch(/[89]\.\d%is how far the price can rise/)
  })

  it('shows nothing of a market whose contract is not the one listed', async () => {
    mockMarket.mockRejectedValue(new NotListedError({ code: 'XLM' }))
    showcase()
    await waitFor(() => expect(pending(document.body)).toBe(0))
    expect(panel().textContent).toContain('—')
    expect(panel().textContent).not.toContain('in the pool')
    expect(tryout().textContent).not.toContain('%')
  })

  it('offers the leverage the market’s contract allows, and tries no more', async () => {
    mockMarket.mockResolvedValue({ ...market, config: { ...market.config, maxLeverage: 3 } })
    showcase()
    const leverage = screen.getByRole('radiogroup', { name: 'Leverage' })
    await waitFor(() => expect(within(leverage).getAllByRole('radio').map((r) => r.textContent)).toEqual(['1x', '2x', '3x']))
    // The 5x a visit starts on is tried at the 3x this market allows.
    expect(within(leverage).getByRole('radio', { name: '3x' }).getAttribute('aria-checked')).toBe('true')
    expect(tryout().textContent).toContain('A 3x long on XLM with 2 USDC')
  })

  it('says what the line is, for the market shown', () => {
    showcase({ sayLine: true })
    expect(panel().textContent).toContain('Go long or short. The line is XLM’s last day on Stellar’s mainnet exchange.')
  })
})
