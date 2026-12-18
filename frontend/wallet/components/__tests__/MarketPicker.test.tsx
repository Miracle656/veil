import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { fireEvent, render, screen } from '@testing-library/react'

// Two markets, so there is something to choose whatever the wallet lists. The
// second is priced by two oracles, not three.
jest.mock('../../lib/perpsMarkets', () => {
  const real = jest.requireActual('../../lib/perpsMarkets')
  const btc = { ...real.DEFAULT_MARKET, slug: 'btc', code: 'BTC', name: 'Bitcoin', digits: 2, sources: ['Reflector', 'RedStone'] }
  return { ...real, PERPS_MARKETS: [real.DEFAULT_MARKET, btc] }
})

import { MarketPicker, type MarketFigures } from '../perps/MarketPicker'
import type { PerpsMarket } from '../../lib/perps'
import { PERPS_MARKETS, type PerpsMarketInfo } from '../../lib/perpsMarkets'

// jsdom has <dialog> but not its methods.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
    this.dispatchEvent(new Event('close'))
  }
})

const [XLM, BTC] = PERPS_MARKETS
const read = (price: bigint | null): PerpsMarket => ({ price, pool: 3_000_000_000n }) as PerpsMarket

function open(figures: (info: PerpsMarketInfo) => MarketFigures) {
  const onPick = jest.fn()
  const onClose = jest.fn()
  render(<MarketPicker open current={XLM} figures={figures} onPick={onPick} onClose={onClose} />)
  return { onPick, onClose }
}
const row = (pair: string) => screen.getByRole('button', { name: new RegExp(`^${pair}`) })

describe('MarketPicker', () => {
  it('starts on the chosen market, and gives each its price, change and pool', () => {
    const { onPick } = open((info) =>
      info === BTC ? { market: read(45_763_560_000_000_000_00n), change: 1.5 } : { market: read(11_897_000_000_000n), change: -0.3 },
    )
    expect(row('XLM-USD').getAttribute('aria-current')).toBe('true')
    expect(document.activeElement).toBe(row('XLM-USD'))
    expect(row('XLM-USD').textContent).toContain('$0.11897')
    expect(row('BTC-USD').textContent).toContain('$45,763.56')
    expect(row('BTC-USD').textContent).toContain('+1.50%')
    expect(row('BTC-USD').textContent).toContain('$300.00')
    fireEvent.click(row('BTC-USD'))
    expect(onPick).toHaveBeenCalledWith(BTC)
  })

  it('tells a paused market from one that could not be read and one still being read', () => {
    open((info) => (info === BTC ? { market: read(null), change: null } : { market: null, change: undefined }))
    expect(row('BTC-USD').textContent).toContain('Paused')
    expect(row('XLM-USD').textContent).not.toContain('Paused')
    expect(row('XLM-USD').querySelectorAll('.skeleton, .veil-pending')).toHaveLength(1)
    expect(row('BTC-USD').querySelectorAll('.skeleton, .veil-pending')).toHaveLength(0)
  })

  it('says what prices the markets listed, however many oracles each has', () => {
    open(() => ({ market: null, change: null }))
    screen.getByText('Each is priced by two or three oracles and settled in USDC on Stellar.')
  })

  it('closes from its button and from the backdrop, not from a click inside', () => {
    const { onClose } = open(() => ({ market: null, change: null }))
    fireEvent.click(screen.getByRole('heading', { name: 'Markets' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('dialog', { name: 'Markets' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
