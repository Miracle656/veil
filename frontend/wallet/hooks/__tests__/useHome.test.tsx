/** When Home shows a skeleton, when it shows a number, and when it reads again. */
import { TextDecoder, TextEncoder } from 'util'

// @stellar/stellar-sdk needs these at module load; jsdom omits them.
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { act, renderHook } from '@testing-library/react'

type Done = (part: 'balances' | 'quotes' | 'lending' | 'activity') => void
const mockRefresh = jest.fn()
jest.mock('@/lib/homeRefresh', () => ({
  refreshHome: (...args: unknown[]) => mockRefresh(...args),
  rememberActivity: jest.fn(),
}))
jest.mock('@veil/events', () => ({ createActivityFeed: jest.fn() }))

import { createActivityFeed } from '@veil/events'

import { useHome } from '../useHome'
import { initActivityFeed } from '../../lib/activityFeed'
import { homeOf, updateHome } from '../../lib/homeSnapshot'

/** Each refresh waits here for the test to answer it. */
let runs: { done: Done; end: (complete: boolean) => void }[] = []
let visit = 0
let wallet = ''

beforeEach(() => {
  runs = []
  wallet = `wallet-${++visit}`
  localStorage.clear()
  mockRefresh.mockReset().mockImplementation((_wallet: string, _spending: string, done: Done) =>
    new Promise<boolean>((end) => { runs.push({ done, end }) }))
})

const read = { spending: 'spending-1', spendingXlm: 100, contractXlm: 0, balancesAt: 1 }
const priced = { quotes: { XLM: { price: 0.1, at: 1 } } }

it('is pending until each part is read for the first time, and only then', async () => {
  const { result } = renderHook(() => useHome(wallet, 'spending-1'))
  expect(result.current.pending).toEqual({ total: true, assets: true, lending: true, activity: true })

  act(() => { updateHome(wallet, read); runs[0].done('balances') })
  // The holdings are known. The total still waits for a price.
  expect(result.current.pending).toMatchObject({ assets: false, total: true })

  act(() => { updateHome(wallet, priced); runs[0].done('quotes') })
  expect(result.current.pending.total).toBe(false)
  expect(result.current.portfolio.totalUsd).toBeCloseTo(10)
})

it('shows the last numbers at once on the next visit, and reads new ones behind them', () => {
  homeOf(wallet)
  updateHome(wallet, { ...read, ...priced, lending: [], activity: [] })

  const { result } = renderHook(() => useHome(wallet, 'spending-1'))
  expect(result.current.pending).toEqual({ total: false, assets: false, lending: false, activity: false })
  expect(result.current.portfolio.totalUsd).toBeCloseTo(10)
  expect(mockRefresh).toHaveBeenCalledTimes(1)
})

it('stops waiting, and says so, when nothing could be read', async () => {
  const { result } = renderHook(() => useHome(wallet, 'spending-1'))
  await act(async () => {
    for (const part of ['balances', 'quotes', 'lending', 'activity'] as const) runs[0].done(part)
    runs[0].end(false)
  })
  expect(result.current.failed).toBe(true)
  expect(result.current.pending.total).toBe(false)
})

it('reads nothing until it knows which spending account to read', () => {
  const { rerender } = renderHook(({ spending }) => useHome(wallet, spending), {
    initialProps: { spending: undefined as string | null | undefined },
  })
  expect(mockRefresh).not.toHaveBeenCalled()
  rerender({ spending: 'spending-1' })
  expect(mockRefresh).toHaveBeenCalledWith(wallet, 'spending-1', expect.any(Function))
})

it('reads again when its tab comes back to the front', () => {
  renderHook(() => useHome(wallet, 'spending-1'))
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(mockRefresh).toHaveBeenCalledTimes(2)
})

it('reads once for payments that arrive together', () => {
  jest.useFakeTimers()
  try {
    ;(createActivityFeed as jest.Mock).mockReturnValue({ stop: () => {} })
    initActivityFeed('spending-1')
    const { onEvent } = (createActivityFeed as jest.Mock).mock.calls[0][0]
    renderHook(() => useHome(wallet, 'spending-1'))
    expect(mockRefresh).toHaveBeenCalledTimes(1)

    act(() => {
      for (let i = 0; i < 100; i++) onEvent({ id: `live-${i}`, type: 'payment_received', amount: '1', asset: 'XLM' })
      jest.advanceTimersByTime(1_000)
    })
    expect(mockRefresh).toHaveBeenCalledTimes(2)
  } finally {
    jest.useRealTimers()
  }
})
