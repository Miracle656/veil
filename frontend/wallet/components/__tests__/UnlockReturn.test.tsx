/**
 * Unlocking goes back to the page that was opened: the real lock page, idle
 * lock and screens, behind a stand-in for Next's router that moves the address
 * and changes the page a moment after it is asked, as the real one does.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const { useSyncExternalStore } = jest.requireActual('react')
  const listeners = new Set<() => void>()
  const go = jest.fn((to: string) => {
    setTimeout(() => {
      window.history.replaceState(null, '', to)
      listeners.forEach((changed) => changed())
    })
  })
  const router = { push: go, replace: go, back: jest.fn() }
  const subscribe = (changed: () => void) => { listeners.add(changed); return () => listeners.delete(changed) }
  const useAt = (part: 'pathname' | 'search') => useSyncExternalStore(subscribe, () => window.location[part])
  return {
    router,
    useRouter: () => router,
    usePathname: () => useAt('pathname'),
    useSearchParams: () => new URLSearchParams(useAt('search')),
  }
})
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {}, PoolV2: {}, PoolContractV1: class {}, PoolContractV2: class {}, RequestType: { Supply: 0, Withdraw: 1 },
}))
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
const mockLogin = jest.fn()
jest.mock('@veil/sdk', () => ({
  ...jest.requireActual('@veil/sdk'),
  useInvisibleWallet: () => ({ login: mockLogin, isPending: false }),
}))
jest.mock('../../lib/feePayer', () => ({
  ...jest.requireActual('../../lib/feePayer'),
  ensureFeePayer: async () => null,
  peekFeePayerAddress: () => 'GOWNER',
}))
jest.mock('../../hooks/useYield', () => ({
  useYield: () => ({ group: undefined, spending: undefined, labels: undefined, readAll: () => {} }),
  useTestUsdcQuote: () => undefined,
  useFee: () => undefined,
}))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))
const horizon = { loadAccount: jest.fn(), submitTransaction: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import { usePathname } from 'next/navigation'
import LockPage from '../../app/lock/page'
import SendPage from '../../app/send/page'
import YieldPage from '../../app/yield/page'
import { ConnectResume } from '../ConnectResume'
import { UnlockReturn } from '../UnlockReturn'
import { CONNECT_APPS } from '../../lib/connect'
import { readPending, writePending } from '../../lib/connectWindow'
import { UNLOCK_RETURN_KEY, visitPage } from '../../lib/unlockReturn'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const WALLET = 'C' + 'A'.repeat(55)
const SHOP = Keypair.random().publicKey()
const spending = Keypair.random()
const REQUEST = `/send?to=${SHOP}&amount=12.5&memo=order+7&memo_type=text`
const SCREENS: Record<string, React.ComponentType> = { '/lock': LockPage, '/send': SendPage, '/yield': YieldPage }

/** The page at the address, and after it what the layout adds, as app/layout.tsx has them. */
function Site() {
  const pathname = usePathname() ?? ''
  const Screen = SCREENS[pathname]
  return <>{Screen ? <Screen key={pathname} /> : <h1>{pathname}</h1>}<ConnectResume /><UnlockReturn /></>
}

const { router } = jest.requireMock('next/navigation') as { router: { push: jest.Mock } }
const at = () => window.location.pathname + window.location.search
/** A full page load: nothing is left of the page before but what the browser keeps. */
function load(address: string) {
  const kept = sessionStorage.getItem(UNLOCK_RETURN_KEY)
  visitPage('/lock', '') // Leaves no page in memory.
  sessionStorage.removeItem(UNLOCK_RETURN_KEY)
  if (kept !== null) sessionStorage.setItem(UNLOCK_RETURN_KEY, kept)
  window.history.replaceState(null, '', address)
  return render(<Site />)
}
const lockScreen = () => screen.findByRole('button', { name: 'Unlock with passkey' })
const unlock = async () => { const button = await lockScreen(); await act(async () => { fireEvent.click(button) }) }
const arrive = (address: string) => waitFor(() => expect(at()).toBe(address))

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ configured: true }) })) as unknown as typeof fetch
  // A wallet recovered from its phrase opens without a passkey prompt.
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  walletLocal.setItem('invisible_wallet_address', WALLET)
  walletLocal.setItem('veil_signer_public_key', spending.publicKey())
  mockLogin.mockResolvedValue({ walletAddress: WALLET })
  horizon.loadAccount.mockResolvedValue({
    balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }],
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  })
})
afterEach(() => jest.useRealTimers())

describe('a link opened in a new tab', () => {
  it('opens after unlocking, and mainnet’s Yield is then open', async () => {
    load('/yield?try=mainnet')
    await arrive('/lock')
    expect(localStorage.getItem('veil_yield_try')).toBeNull()
    await unlock()
    await arrive('/yield?try=mainnet')
    await waitFor(() => expect(localStorage.getItem('veil_yield_try')).toBe('mainnet'))
  })

  it('opens after the lock page was loaded again, as changing the network does', async () => {
    const first = load('/yield?try=mainnet')
    await arrive('/lock')
    await lockScreen()
    first.unmount()
    load('/lock')
    await unlock()
    await arrive('/yield?try=mainnet')
  })

  it('opens only the once: the next unlock leads Home', async () => {
    const first = load('/yield')
    await arrive('/lock')
    await unlock()
    await arrive('/yield')
    first.unmount()
    walletSession.removeItem('invisible_wallet_address')
    load('/lock')
    await unlock()
    await arrive('/dashboard')
  })

  it('leads Home when the lock page is all that was opened', async () => {
    load('/lock')
    await unlock()
    await arrive('/dashboard')
  })

  it.each(['/lock?next=/yield', '/lock?returnTo=//example.com', '/lock?to=https://example.com'])('takes no direction from the address %s', async (address) => {
    load(address)
    await unlock()
    await arrive('/dashboard')
  })
})

describe('a payment request in a link', () => {
  // Breaks: the request is lost, or paid without being read.
  it('is filled in to be read after unlocking, and nothing is sent', async () => {
    load(REQUEST)
    await arrive('/lock')
    await unlock()
    await arrive(REQUEST)
    await screen.findByText(/available/)
    expect((screen.getByLabelText(/^To$/) as HTMLInputElement).value).toBe(SHOP)
    expect((screen.getByLabelText(/^Amount in/) as HTMLInputElement).value).toBe('12.5')
    screen.getByRole('button', { name: /^Review/ })
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
  })

  it('is on the screen exactly as when the link is opened unlocked', async () => {
    walletSession.setItem('invisible_wallet_address', WALLET)
    const form = async () => { await screen.findByText(/available/); return document.querySelector('form')!.outerHTML.replace(/_r_\w+_|:r\w+:/g, 'id') }
    const unlocked = load(REQUEST)
    const asOpened = await form()
    unlocked.unmount()
    walletSession.removeItem('invisible_wallet_address')
    load(REQUEST)
    await arrive('/lock')
    await unlock()
    await arrive(REQUEST)
    expect(await form()).toBe(asOpened)
  })
})

describe('the idle lock', () => {
  const idle = async () => {
    jest.useFakeTimers()
    load(REQUEST)
    await act(async () => { await jest.advanceTimersByTimeAsync(5 * 60_000 + 10) })
    jest.useRealTimers()
  }

  it('comes back to the page, and keeps nothing else of the session', async () => {
    walletSession.setItem('invisible_wallet_address', WALLET)
    walletSession.setItem('veil_signer_secret', spending.secret())
    await idle()
    expect(at()).toBe('/lock')
    expect(Object.values({ ...sessionStorage })).toEqual([REQUEST])
    await unlock()
    await arrive(REQUEST)
  })

  // Breaks: the payment comes back on its own, and the app that asked for it never hears of it.
  it('does not bring back a payment another app asked for, whose request is gone', async () => {
    walletSession.setItem('invisible_wallet_address', WALLET)
    writePending({
      appId: 'santa',
      origin: CONNECT_APPS.santa.origins[0],
      request: { type: 'pay', id: 'request-1', to: SHOP, amount: '12.5', asset: 'XLM', reference: 'order7' },
    })
    await idle()
    expect(readPending()).toBeNull()
    await unlock()
    await arrive('/dashboard')
  })
})

describe('another app’s request', () => {
  it('still comes back through Home, to be read on its own page', async () => {
    writePending({ appId: 'santa', origin: CONNECT_APPS.santa.origins[0], request: { type: 'connect', id: 'request-1' } })
    load('/connect?app=santa')
    // What its "Unlock my wallet" does.
    await act(async () => { router.push('/lock') })
    await unlock()
    await arrive('/connect?app=santa')
    expect(router.push).toHaveBeenCalledWith('/dashboard')
  })
})

describe('an unlock that does not open the wallet', () => {
  it('stays on the lock page when it fails, and goes back once it works', async () => {
    mockLogin.mockRejectedValueOnce(new Error('No answer'))
    load('/yield')
    await arrive('/lock')
    await unlock()
    await screen.findByRole('alert')
    expect(at()).toBe('/lock')
    await unlock()
    await arrive('/yield')
  })

  it('refuses another wallet than the one before', async () => {
    load('/yield')
    await arrive('/lock')
    walletSession.setItem('invisible_wallet_address', 'C' + 'B'.repeat(55))
    await unlock()
    expect((await screen.findByRole('alert')).textContent).toContain('Account mismatch detected.')
    expect(at()).toBe('/lock')
  })

  it('leads to creating a wallet when this network has none', async () => {
    walletLocal.removeItem('invisible_wallet_address')
    mockLogin.mockResolvedValue(null)
    load('/yield')
    await arrive('/lock')
    await unlock()
    expect((await screen.findByRole('alert')).textContent).toContain('Taking you to create it')
    await waitFor(() => expect(at()).toBe('/'), { timeout: 2_500 })
  })
})
