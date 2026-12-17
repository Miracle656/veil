import {
  WALLET_MODE_BOOT_SCRIPT,
  WALLET_MODE_STORAGE_KEY,
  getWalletMode,
  isDefiPath,
  setWalletMode,
  subscribeWalletMode,
} from '../walletMode'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { DEFI_FEATURES, workingScreen } from '../defiFeatures'

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-wallet-mode')
})

describe('wallet mode', () => {
  it('starts in Basic', () => {
    expect(getWalletMode()).toBe('basic')
  })

  it('switches to DeFi and back, remembering the choice', () => {
    setWalletMode('defi')
    expect(document.documentElement.getAttribute('data-wallet-mode')).toBe('defi')
    expect(localStorage.getItem(WALLET_MODE_STORAGE_KEY)).toBe('defi')
    expect(getWalletMode()).toBe('defi')

    setWalletMode('basic')
    expect(document.documentElement.hasAttribute('data-wallet-mode')).toBe(false)
    expect(localStorage.getItem(WALLET_MODE_STORAGE_KEY)).toBeNull()
    expect(getWalletMode()).toBe('basic')
  })

  it('tells subscribers, and stops when they unsubscribe', () => {
    const onChange = jest.fn()
    const unsubscribe = subscribeWalletMode(onChange)
    setWalletMode('defi')
    expect(onChange).toHaveBeenCalledTimes(1)
    unsubscribe()
    setWalletMode('basic')
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('follows a change made in another tab', () => {
    const onChange = jest.fn()
    const unsubscribe = subscribeWalletMode(onChange)
    window.dispatchEvent(new StorageEvent('storage', { key: WALLET_MODE_STORAGE_KEY, newValue: 'defi' }))
    expect(getWalletMode()).toBe('defi')
    window.dispatchEvent(new StorageEvent('storage', { key: WALLET_MODE_STORAGE_KEY, newValue: null }))
    expect(getWalletMode()).toBe('basic')
    window.dispatchEvent(new StorageEvent('storage', { key: 'some_other_key', newValue: 'defi' }))
    expect(onChange).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('still switches when storage is unavailable', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => setWalletMode('defi')).not.toThrow()
    expect(getWalletMode()).toBe('defi')
    setItem.mockRestore()
  })

  it('treats anything stored but "defi" as Basic', () => {
    localStorage.setItem(WALLET_MODE_STORAGE_KEY, 'pro')
    new Function(WALLET_MODE_BOOT_SCRIPT)()
    expect(getWalletMode()).toBe('basic')
  })

  it('boot script applies a stored choice before React runs', () => {
    localStorage.setItem(WALLET_MODE_STORAGE_KEY, 'defi')
    new Function(WALLET_MODE_BOOT_SCRIPT)()
    expect(getWalletMode()).toBe('defi')
  })
})

describe('isDefiPath', () => {
  it('matches the DeFi overview and its screens only', () => {
    expect(isDefiPath('/defi')).toBe(true)
    expect(isDefiPath('/defi/perps')).toBe(true)
    expect(isDefiPath('/defiant')).toBe(false)
    expect(isDefiPath('/dashboard')).toBe(false)
  })
})

describe('DeFi screens', () => {
  it('have unique slugs, and say they are being built until they work', () => {
    const slugs = DEFI_FEATURES.map((f) => f.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
    for (const f of DEFI_FEATURES) {
      expect(['building', 'testnet', 'live']).toContain(f.status)
      expect(f.summary.trim().length).toBeGreaterThan(0)
      expect(f.plan.trim().length).toBeGreaterThan(0)
    }
  })

  it('name the screen that does the job once they work, and only then', () => {
    for (const f of DEFI_FEATURES) {
      if (f.status === 'building') {
        expect(f.works).toBeUndefined()
        continue
      }
      expect(f.works?.now.trim().length).toBeGreaterThan(0)
      expect(f.works?.label.trim().length).toBeGreaterThan(0)
      // A real page of this app, so the tile never opens a 404.
      expect(existsSync(join(__dirname, '../../app', f.works!.href, 'page.tsx'))).toBe(true)
    }
  })

  it('send Cross-chain to the deposit page, which works on testnet', () => {
    const crossChain = DEFI_FEATURES.find((f) => f.slug === 'cross-chain')
    expect(crossChain?.status).toBe('testnet')
    expect(crossChain?.works?.href).toBe('/receive/other-chain')
  })

  it('send Perps to its testnet screen, which needs no v2 test wallet', () => {
    const perps = DEFI_FEATURES.find((f) => f.slug === 'perps')!
    expect(perps.status).toBe('testnet')
    expect(workingScreen(perps, false)).toBe('/perps')
  })

  it('send Agent limits to its testnet screen', () => {
    const agentLimits = DEFI_FEATURES.find((f) => f.slug === 'agent-limits')
    expect(agentLimits?.status).toBe('testnet')
    expect(agentLimits?.works?.href).toBe('/agent-limits')
  })

  // Breaks: a production build without the v2 test would send the tile to a 404.
  it('open a screen on the v2 test wallet only in a build that offers it', () => {
    const agentLimits = DEFI_FEATURES.find((f) => f.slug === 'agent-limits')!
    const crossChain = DEFI_FEATURES.find((f) => f.slug === 'cross-chain')!
    const stocks = DEFI_FEATURES.find((f) => f.slug === 'stocks')!
    expect(workingScreen(agentLimits, true)).toBe('/agent-limits')
    expect(workingScreen(agentLimits, false)).toBeNull()
    expect(workingScreen(crossChain, false)).toBe('/receive/other-chain')
    expect(workingScreen(stocks, true)).toBeNull()
  })
})
