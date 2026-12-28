/**
 * From a page that works only on testnet to testnet and back: the offer on
 * mainnet, the lock screen with no wallet or only a mainnet one, "Testnet" at
 * the top, and the switch in Settings.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder, PublicKeyCredential: class {} })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: async () => false }))
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }
  return { router, useRouter: () => router, useSearchParams: () => new URLSearchParams(window.location.search), usePathname: () => window.location.pathname }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
const mockSwitch = jest.fn((_to: string) => true)
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const on: { name: 'testnet' | 'mainnet' } = { name: 'mainnet' }
  return {
    ...real,
    on,
    getNetwork: () => real.NETWORKS[on.name],
    getNetworkName: () => on.name,
    namespaceKey: (key: string, network = on.name) => real.namespaceKey(key, network),
    namespacedStorageAdapter: {
      getItem: (key: string) => localStorage.getItem(real.namespaceKey(key, on.name)),
      setItem: (key: string, value: string) => localStorage.setItem(real.namespaceKey(key, on.name), value),
      removeItem: (key: string) => localStorage.removeItem(real.namespaceKey(key, on.name)),
    },
    buildFriendbotUrl: (address: string) => (on.name === 'testnet' ? `https://friendbot.test/?addr=${address}` : null),
    setActiveNetwork: (to: string) => mockSwitch(to),
  }
})
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))
const mockRegister = jest.fn()
jest.mock('@veil/sdk', () => ({
  ...jest.requireActual('@veil/sdk'),
  useInvisibleWallet: () => ({ register: mockRegister, login: async () => ({ walletAddress: WALLET }), isPending: false }),
}))
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {}, PoolV2: {}, PoolContractV1: class {}, PoolContractV2: class {}, RequestType: { Supply: 0, Withdraw: 1 },
}))
jest.mock('../../lib/supabase', () => ({ trackWalletCreated: jest.fn() }))
jest.mock('../../hooks/useYield', () => ({
  useYield: () => ({ group: undefined, spending: undefined, labels: {}, readAll: () => {} }),
  useTestUsdcQuote: () => undefined,
  useFee: () => undefined,
}))

import PerpsPage from '../../app/perps/page'
import PayPerUsePage from '../../app/pay-per-use/page'
import YieldPage from '../../app/yield/page'
import LockPage from '../../app/lock/page'
import { clearFeePayer } from '../../lib/feePayer'
import { UNLOCK_RETURN_KEY } from '../../lib/unlockReturn'
import { useTestMoney } from '../../hooks/useTestMoney'
import { EmptyTestWallet } from '../defi/EmptyTestWallet'
import { CreateWallet } from '../CreateWallet'
import { TestnetMark } from '../TestnetMark'
import { NetworkSwitcher } from '../NetworkSwitcher'

const on = (jest.requireMock('../../lib/network') as { on: { name: 'testnet' | 'mainnet' } }).on
const { router } = jest.requireMock('next/navigation') as { router: { push: jest.Mock; replace: jest.Mock } }
const realFetch = globalThis.fetch
const asked: string[] = []
/** How Friendbot answers: it fills the account, says no, or never answers. */
let friendbot: 'fills' | 'refuses' | 'silent' = 'fills'
let funded = false
/** What the passkey's own secret is, as the browser gives it. */
const prf = new Uint8Array(32).fill(7).buffer

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  jest.clearAllMocks()
  asked.length = 0
  friendbot = 'fills'
  funded = false
  on.name = 'mainnet'
  mockSwitch.mockReturnValue(true)
  window.history.replaceState(null, '', '/')
  jest.spyOn(console, 'error').mockImplementation(() => {})
  Object.assign(globalThis, {
    fetch: async (url: string) => {
      asked.push(String(url))
      if (/accounts\//.test(String(url))) return funded ? { ok: true, status: 200 } : { ok: false, status: 404 }
      if (String(url).startsWith('https://friendbot.test/')) {
        if (friendbot === 'silent') return new Promise(() => {})
        if (friendbot === 'refuses') return { ok: false, status: 502 }
        funded = true
      }
      return { ok: true, status: 200, json: async () => ({ configured: true }) }
    },
  })
  Object.defineProperty(navigator, 'credentials', {
    value: { get: async () => ({ getClientExtensionResults: () => ({ prf: { results: { first: prf } } }) }) },
    configurable: true,
  })
  mockRegister.mockImplementation(async () => {
    localStorage.setItem('invisible_wallet_key_id', 'QUJDRA')
    localStorage.setItem('invisible_wallet_public_key', '04')
    localStorage.setItem('invisible_wallet_address', WALLET)
    return {}
  })
})
afterEach(() => {
  clearFeePayer()
  jest.restoreAllMocks()
  Object.assign(globalThis, { fetch: realFetch })
})

const TRY = { name: 'Try it with test money' }

// Breaks: somebody sent to a testnet page has no way to testnet from it, or is asked for a wallet first.
it.each([['Perps', PerpsPage], ['Pay per use', PayPerUsePage], ['Yield', YieldPage]])(
  '%s on mainnet offers testnet in one press, before there is any wallet',
  async (_name, Page) => {
    render(<Page />)
    expect(screen.getByText(/on testnet/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', TRY))
    expect(mockSwitch.mock.calls).toEqual([['testnet']])
    expect(router.replace).not.toHaveBeenCalled()
  },
)

it('says so when the browser would not keep the change', async () => {
  mockSwitch.mockReturnValue(false)
  render(<PerpsPage />)
  fireEvent.click(await screen.findByRole('button', TRY))
  expect((await screen.findByRole('alert')).textContent).toMatch('did not let Veil keep the change')
  expect((screen.getByRole('button', TRY) as HTMLButtonElement).disabled).toBe(false)
})

// Breaks: what is lent on mainnet cannot be reached, because its page only talks of testnet.
it('Yield on mainnet still asks somebody with a wallet to unlock it', async () => {
  localStorage.setItem('invisible_wallet_address_mainnet', WALLET)
  render(<YieldPage />)
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/lock'))
  expect(screen.queryByRole('button', TRY)).toBeNull()
})

// Breaks: the lock screen says "Create a wallet" with nothing to press, and the page asked for is forgotten.
it('the lock screen with no wallet makes one, fills it on testnet, and goes on to the page', async () => {
  on.name = 'testnet'
  sessionStorage.setItem(UNLOCK_RETURN_KEY, '/perps')
  render(<LockPage />)
  expect(screen.queryByRole('button', { name: 'Unlock with passkey' })).toBeNull()
  expect(screen.getByText(/test money, which has no value/)).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: 'Create wallet' }))
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/perps'), { timeout: 4000 })
  expect(mockRegister).toHaveBeenCalledTimes(1)
  expect(asked.some((url) => url.startsWith('https://friendbot.test/'))).toBe(true)
})

// Breaks: the test network's faucet is down, and a visitor looks at "Setting up your wallet" for ever.
it('making a wallet goes on to the page when Friendbot never answers', async () => {
  const realTimeout = globalThis.setTimeout
  jest.useFakeTimers()
  try {
    friendbot = 'silent'
    on.name = 'testnet'
    sessionStorage.setItem(UNLOCK_RETURN_KEY, '/perps')
    render(<LockPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Create wallet' }))
    // The clock is moved by hand, and the passkey's key still takes real time to make.
    let past = 0
    while (past < 20_000 && !router.push.mock.calls.length) {
      await act(async () => { await jest.advanceTimersByTimeAsync(200); await new Promise((resolve) => realTimeout(resolve, 2)) })
      past += 200
    }
    expect(asked.some((url) => url.startsWith('https://friendbot.test/'))).toBe(true)
    expect(router.push).toHaveBeenCalledWith('/perps')
  } finally {
    jest.useRealTimers()
  }
})

describe('a test wallet that opened empty', () => {
  const Page = ({ owner, onFilled }: { owner: string | null; onFilled: () => void }) => {
    const money = useTestMoney(owner, onFilled)
    return <><EmptyTestWallet money={money} /><p>{money.empty ? 'nothing to spend' : 'ready'}</p></>
  }
  const filled = () => asked.filter((url) => url.startsWith('https://friendbot.test/')).length

  // Breaks: a wallet Friendbot missed stays empty for good, and no page says why nothing works.
  it('is filled as a page opens, and read again', async () => {
    on.name = 'testnet'
    const onFilled = jest.fn()
    render(<Page owner="GOWNER" onFilled={onFilled} />)
    await waitFor(() => expect(onFilled).toHaveBeenCalledTimes(1))
    expect(filled()).toBe(1)
    expect(screen.queryByText('Your test wallet is empty')).toBeNull()
  })

  it('says so when Friendbot is down, with a button that fills it once it is back', async () => {
    on.name = 'testnet'
    friendbot = 'refuses'
    const onFilled = jest.fn()
    render(<Page owner="GOWNER" onFilled={onFilled} />)
    const button = await screen.findByRole('button', { name: 'Fill it with test money' })
    screen.getByText('Your test wallet is empty')
    screen.getByText('nothing to spend')
    expect(onFilled).not.toHaveBeenCalled()
    friendbot = 'fills'
    fireEvent.click(button)
    await screen.findByText('ready')
    expect(onFilled).toHaveBeenCalledTimes(1)
  })

  // Breaks: a real wallet with nothing in it is offered test money, or a full one is called empty because Horizon is down.
  it('is never said on mainnet, nor when the network did not say', async () => {
    render(<Page owner="GOWNER" onFilled={() => {}} />)
    on.name = 'testnet'
    Object.assign(globalThis, { fetch: async (url: string) => { asked.push(url); throw new TypeError('Failed to fetch') } })
    render(<Page owner="GOTHER" onFilled={() => {}} />)
    await act(async () => {})
    expect(screen.getAllByText('ready')).toHaveLength(2)
    expect(filled()).toBe(0)
  })
})

describe('the lock screen says which wallet it opens', () => {
  const lead = () => document.querySelector('.veil-lead')?.textContent
  const wallet = (suffix: string) => {
    localStorage.setItem(`invisible_wallet_key_id${suffix}`, 'QUJDRA')
    localStorage.setItem(`invisible_wallet_address${suffix}`, WALLET)
  }

  it('the test wallet, beside a mainnet one or alone', () => {
    on.name = 'testnet'
    wallet('')
    const alone = render(<LockPage />)
    expect(lead()).toBe('This opens your test wallet. Test money has no value.')
    alone.unmount()
    wallet('_mainnet')
    render(<LockPage />)
    expect(lead()).toBe('This opens your test wallet. Test money has no value. Your mainnet wallet stays as it is.')
    screen.getByRole('button', { name: 'Unlock with passkey' })
  })

  // Breaks: somebody who only tried testnet opens a real wallet without being told that it is one.
  it('that a mainnet one is made, and is for real money, when there was only a test one', () => {
    wallet('')
    render(<LockPage />)
    expect(lead()).toMatch(/^You have no mainnet wallet.*makes one.*real money/)
    screen.getByRole('button', { name: 'Make it with my passkey' })
  })

  it('and changes nothing for a mainnet wallet', () => {
    wallet('_mainnet')
    render(<LockPage />)
    expect(lead()).toMatch(/^Use your passkey to open it/)
  })

  // Breaks: "Nothing was sent" on a screen where nothing was being sent.
  it('that it is still locked when the passkey was not used', async () => {
    wallet('_mainnet')
    Object.defineProperty(navigator, 'credentials', {
      value: { get: async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }) } },
      configurable: true,
    })
    render(<LockPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Unlock with passkey' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Your passkey was not used, so the wallet is still locked. Try again.')
  })
})

// Breaks: the switch does nothing and says nothing in a browser that keeps nothing.
it('the switch says so when the browser did not keep the choice', async () => {
  mockSwitch.mockReturnValue(false)
  render(<NetworkSwitcher />)
  fireEvent.click(await screen.findByRole('radio', { name: 'Testnet' }))
  expect((await screen.findByRole('alert')).textContent).toMatch('did not let Veil keep the change')
})

// Breaks: a mainnet wallet's owner reaches testnet with an empty account and can do nothing there, or their own wallet is changed.
it.each(['prf-raw', 'random'])('with only a mainnet wallet (its key: %s), its passkey opens a filled testnet one', async (mode) => {
  const mainnet = {
    invisible_wallet_key_id_mainnet: 'QUJDRA',
    invisible_wallet_public_key_mainnet: '04',
    invisible_wallet_address_mainnet: WALLET,
    veil_feepayer_mode: mode,
    ...(mode === 'random' ? { veil_signer_secret_mainnet: 'a stand-in' } : {}),
  }
  for (const [key, value] of Object.entries(mainnet)) localStorage.setItem(key, value)
  on.name = 'testnet'
  sessionStorage.setItem(UNLOCK_RETURN_KEY, '/perps')
  render(<LockPage />)
  expect(screen.getByText(/^This makes a test wallet.*no value\. Your mainnet wallet stays as it is\.$/)).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: 'Make it with my passkey' }))
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/perps'))
  const spending = sessionStorage.getItem('veil_signer_public_key')
  expect(asked).toContain(`https://friendbot.test/?addr=${spending}`)
  for (const [key, value] of Object.entries(mainnet)) expect([key, localStorage.getItem(key)]).toEqual([key, value])
})

// Breaks: somebody who tried Veil with test money first, with a passkey that makes no keys, comes to mainnet and gets a
// wallet that can never sign: no key is made for it, and "Set up fee-payer" makes none either.
it.each([
  ['made with the same passkey', 'Make it with my passkey', true],
  ['made with a new one', 'Create wallet', true],
  ['there before, whose key is gone', 'Unlock with passkey', false],
])('beside a random test key, a mainnet wallet %s', async (_which, press, first) => {
  Object.defineProperty(navigator, 'credentials', { value: { get: async () => ({ getClientExtensionResults: () => ({}) }) }, configurable: true })
  const testnet = {
    invisible_wallet_key_id: 'QUJDRA',
    invisible_wallet_public_key: '04',
    invisible_wallet_address: WALLET,
    veil_signer_secret: Keypair.random().secret(),
  }
  for (const [key, value] of Object.entries(testnet)) localStorage.setItem(key, value)
  localStorage.setItem('veil_feepayer_mode', 'random')
  // Money may still be on the key that is gone, so another in its place would hide that.
  if (!first) localStorage.setItem('invisible_wallet_address_mainnet', WALLET)
  const anew = press === 'Create wallet'
  mockRegister.mockImplementation(async () => {
    for (const key of ['key_id', 'public_key', 'address']) localStorage.setItem(`invisible_wallet_${key}_mainnet`, 'QUJDRA')
    return {}
  })
  render(anew ? <CreateWallet title="" lead="" /> : <LockPage />)
  fireEvent.click(await screen.findByRole('button', { name: press }))
  if (anew) await screen.findByText('Wallet created')
  else await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/dashboard'))
  const secret = localStorage.getItem('veil_signer_secret_mainnet')
  expect(secret !== null).toBe(first)
  expect(secret).not.toBe(testnet.veil_signer_secret)
  for (const [key, value] of Object.entries(testnet)) expect([key, localStorage.getItem(key)]).toEqual([key, value])
})

// Breaks: a wallet brought back from its 12 words, which cannot sign here, is all testnet offers.
it('makes a new passkey on testnet when the mainnet wallet has none', async () => {
  localStorage.setItem('invisible_wallet_key_id_mainnet', 'recovery')
  on.name = 'testnet'
  render(<LockPage />)
  expect(await screen.findByRole('button', { name: 'Create wallet' })).toBeTruthy()
  // Their real wallet is in this browser, so it is not said that there is none.
  expect(screen.getByText(/^There is no test wallet in this browser yet.*Your mainnet wallet stays as it is\.$/)).toBeTruthy()
})

// Breaks: the words of a testnet wallet make a new, empty address on mainnet, and Home there asks for words that were never saved on it.
it('makes a new passkey on mainnet when the testnet wallet has none', async () => {
  localStorage.setItem('invisible_wallet_key_id', 'recovery')
  localStorage.setItem('invisible_wallet_public_key', 'QUJDRA')
  on.name = 'mainnet'
  render(<LockPage />)
  expect(await screen.findByRole('button', { name: 'Create wallet' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Recover existing wallet' })).toBeTruthy()
  expect(localStorage.getItem('invisible_wallet_key_id_mainnet')).toBeNull()
})

describe('“Testnet” at the top', () => {
  // Breaks: test money is taken for real, or there is no way back.
  it('stands there on testnet, and one press goes back to mainnet', async () => {
    on.name = 'testnet'
    render(<TestnetMark />)
    fireEvent.click(await screen.findByRole('button', { name: 'Testnet Back to mainnet' }))
    expect(mockSwitch.mock.calls).toEqual([['mainnet']])
  })

  it('is not there on mainnet', () => {
    const { container } = render(<TestnetMark />)
    expect(container.textContent).toBe('')
  })

  it('leads nowhere where mainnet cannot be reached', async () => {
    on.name = 'testnet'
    Object.assign(globalThis, { fetch: async () => ({ ok: true, json: async () => ({ configured: false }) }) })
    render(<><TestnetMark /><NetworkSwitcher /></>)
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Mainnet' }) as HTMLButtonElement).disabled).toBe(true))
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getAllByText('Testnet').length).toBe(2)
  })
})
