import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen } from '@testing-library/react'

import { ModeSplash, SPLASH_LANDING_LIMIT, SPLASH_TIMING, splashItems } from '../ModeSplash'
import { getWalletMode, requestWalletMode, setWalletMode } from '../../lib/walletMode'

// The page the router shows. A test moves it to stand for a finished navigation.
let mockPath = '/dashboard'
jest.mock('next/navigation', () => ({ usePathname: () => mockPath }))

// The wallet's network, which a test can turn to mainnet.
let mockNetwork = 'testnet'
jest.mock('@/lib/network', () => ({ ...jest.requireActual('@/lib/network'), getNetworkName: () => mockNetwork }))

const splash = () => document.querySelector<HTMLElement>('[data-testid="mode-splash"]')

function reducedMotion(on: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({ matches: on && query.includes('reduce'), media: query }),
  })
}

beforeEach(() => {
  jest.useFakeTimers()
  mockPath = '/dashboard'
  mockNetwork = 'testnet'
  setWalletMode('basic')
  reducedMotion(false)
})

afterEach(() => {
  jest.useRealTimers()
})

describe('ModeSplash', () => {
  it('fades in, switches under cover, then fades away', () => {
    render(<ModeSplash />)
    const after = jest.fn()
    act(() => requestWalletMode('defi', after))

    expect(splash()?.dataset.phase).toBe('in')
    expect(splash()?.textContent).toContain('DeFi')
    // Not yet: the page is still visible through the splash.
    expect(getWalletMode()).toBe('basic')
    expect(after).not.toHaveBeenCalled()

    act(() => jest.advanceTimersByTime(20))
    expect(splash()?.dataset.phase).toBe('shown')

    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeIn))
    expect(getWalletMode()).toBe('defi')
    expect(after).toHaveBeenCalledTimes(1)

    act(() => jest.advanceTimersByTime(SPLASH_TIMING.hold))
    expect(splash()?.dataset.phase).toBe('out')

    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeOut))
    expect(splash()).toBeNull()
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('says where it goes on the way back to Basic', () => {
    setWalletMode('defi')
    render(<ModeSplash />)
    act(() => requestWalletMode('basic'))
    expect(splash()?.dataset.mode).toBe('basic')
    expect(splash()?.textContent).toContain('The everyday wallet')
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeIn + SPLASH_TIMING.hold + SPLASH_TIMING.fadeOut))
    expect(getWalletMode()).toBe('basic')
    expect(splash()).toBeNull()
  })

  it('ends early on a tap, making the change at once', () => {
    render(<ModeSplash />)
    const after = jest.fn()
    act(() => requestWalletMode('defi', after))
    fireEvent.click(splash()!)
    expect(getWalletMode()).toBe('defi')
    expect(after).toHaveBeenCalledTimes(1)
    expect(splash()?.dataset.phase).toBe('out')
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeOut))
    expect(splash()).toBeNull()
    // The timers it cancelled do not run the change again.
    act(() => jest.advanceTimersByTime(5000))
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('ends early on a key', () => {
    render(<ModeSplash />)
    act(() => requestWalletMode('defi'))
    act(() => jest.advanceTimersByTime(20))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(getWalletMode()).toBe('defi')
    expect(splash()?.dataset.phase).toBe('out')
  })

  it('skips the splash with reduced motion, and still announces the mode', () => {
    reducedMotion(true)
    render(<ModeSplash />)
    const after = jest.fn()
    act(() => requestWalletMode('defi', after))
    expect(splash()).toBeNull()
    expect(getWalletMode()).toBe('defi')
    expect(after).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toMatch(/^DeFi mode\./)
  })

  it('makes a waiting change before starting the next one', () => {
    render(<ModeSplash />)
    const first = jest.fn()
    act(() => requestWalletMode('defi', first))
    act(() => requestWalletMode('basic'))
    expect(first).toHaveBeenCalledTimes(1)
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeIn))
    expect(getWalletMode()).toBe('basic')
  })

  it('still makes the change if it goes away mid-splash', () => {
    const { unmount } = render(<ModeSplash />)
    act(() => requestWalletMode('defi'))
    unmount()
    expect(getWalletMode()).toBe('defi')
  })
})

describe('ModeSplash, when a change moves to another page', () => {
  const home = () => '/dashboard'

  beforeEach(() => {
    mockPath = '/perps'
    setWalletMode('defi')
  })

  it('stays past its hold until that page shows, then fades', () => {
    const { rerender } = render(<ModeSplash />)
    act(() => requestWalletMode('basic', home))
    act(() => jest.advanceTimersByTime(20 + SPLASH_TIMING.fadeIn + SPLASH_TIMING.hold))
    expect(getWalletMode()).toBe('basic')
    expect(splash()?.dataset.phase).toBe('shown')

    mockPath = '/dashboard'
    rerender(<ModeSplash />)
    expect(splash()?.dataset.phase).toBe('out')
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeOut))
    expect(splash()).toBeNull()
  })

  it('fades on time when the page shows during the hold', () => {
    const { rerender } = render(<ModeSplash />)
    act(() => requestWalletMode('basic', home))
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeIn + 100))
    mockPath = '/dashboard'
    rerender(<ModeSplash />)
    expect(splash()?.dataset.phase).toBe('shown')
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.hold))
    expect(splash()?.dataset.phase).toBe('out')
  })

  it('stops waiting after its limit', () => {
    render(<ModeSplash />)
    act(() => requestWalletMode('basic', home))
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeIn + SPLASH_TIMING.hold + SPLASH_LANDING_LIMIT - 1))
    expect(splash()?.dataset.phase).toBe('shown')
    act(() => jest.advanceTimersByTime(1))
    expect(splash()?.dataset.phase).toBe('out')
  })

  it('still ends at once on a tap', () => {
    render(<ModeSplash />)
    act(() => requestWalletMode('basic', home))
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeIn + SPLASH_TIMING.hold))
    fireEvent.click(splash()!)
    expect(splash()?.dataset.phase).toBe('out')
  })

  it('does not wait for the page it is already on', () => {
    render(<ModeSplash />)
    act(() => requestWalletMode('basic', () => '/perps'))
    act(() => jest.advanceTimersByTime(SPLASH_TIMING.fadeIn + SPLASH_TIMING.hold))
    expect(splash()?.dataset.phase).toBe('out')
  })
})

describe('requestWalletMode without a splash', () => {
  it('switches at once', () => {
    const after = jest.fn()
    requestWalletMode('defi', after)
    expect(getWalletMode()).toBe('defi')
    expect(after).toHaveBeenCalledTimes(1)
  })
})

describe('splashItems', () => {
  it.each([
    ['live while it is open to everyone', true, 'Live'],
    ['closed while it is closed to the public', false, 'Closed for now'],
  ])('marks Yield on mainnet as %s, Perps as on testnet only, and Cross-chain as real', (_case, open, status) => {
    mockNetwork = 'mainnet'
    let items!: typeof splashItems
    jest.isolateModules(() => {
      jest.doMock('../../lib/yield/openToAll', () => ({ MAINNET_OPEN_TO_ALL: open }))
      items = jest.requireActual('../ModeSplash').splashItems
    })
    jest.dontMock('../../lib/yield/openToAll')
    const defi = items('defi')
    expect(defi.find((d) => d.item.label === 'Yield')?.status).toBe(status)
    expect(defi.find((d) => d.item.label === 'Perps')?.status).toBe('Testnet only')
    expect(defi.find((d) => d.item.label === 'Cross-chain')?.status).toBe('Real USDC')
  })

  it('lists the DeFi screens with their status, and the everyday ones for Basic', () => {
    const defi = splashItems('defi')
    expect(defi.map((d) => d.item.label)).toEqual(['Perps', 'Cross-chain', 'Liquidity pools', 'Yield', 'Agent limits', 'Stocks'])
    expect(defi.find((d) => d.item.label === 'Perps')?.status).toBe('Testnet')
    expect(defi.find((d) => d.item.label === 'Stocks')?.status).toBe('Not built yet')
    expect(defi.find((d) => d.item.label === 'Liquidity pools')?.status).toBe('Testnet')
    expect(defi.find((d) => d.item.label === 'Yield')?.status).toBe('Testnet')
    expect(splashItems('basic').map((d) => d.item.label)).toEqual([
      'Send',
      'Receive',
      'Swap',
      'Buy with naira',
      'Earn',
      'Bills & airtime',
    ])
  })
})
