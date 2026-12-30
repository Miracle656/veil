/**
 * Home and Activity through their real pages: what they say about money and
 * payments that could not be read, and about money that has just moved. What
 * the network answers is put straight into Home's snapshot.
 */
import { TextDecoder, TextEncoder } from 'util'

Object.assign(globalThis, { TextEncoder, TextDecoder })

import * as React from 'react'

Object.assign(globalThis, { React })

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { StrKey } from '@stellar/stellar-sdk'
import { encodeMuxedContract } from '@veil/muxed-contract'

// One router for every render, as Next's own is.
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams(''), usePathname: () => '/dashboard' }
})

type Part = 'balances' | 'quotes' | 'lending' | 'activity'
/** What the next refresh finds, and whether it found all of it. */
let answer: { parts: Record<string, unknown>; complete: boolean } = { parts: {}, complete: true }
jest.mock('@/lib/homeRefresh', () => ({
  refreshHome: async (wallet: string, _spending: string, done: (part: Part) => void) => {
    jest.requireActual('@/lib/homeSnapshot').updateHome(wallet, answer.parts)
    for (const part of ['balances', 'quotes', 'lending', 'activity'] as const) done(part)
    return answer.complete
  },
  refreshActivity: async (wallet: string) => jest.requireActual('@/lib/homeSnapshot').updateHome(wallet, answer.parts),
  rememberActivity: () => {},
}))

let mockSpending: string | null = 'GSPENDING'
/** The key of that account, when it is open here. */
let mockOpen = true
/** What Home finds out about the key: made without PRF, and whether its only copy is here. */
let mockKey = { downgraded: false, onlyHere: false }
/** The wallet came back with its 12 words and has no passkey here. */
let mockWords = false
jest.mock('@/lib/feePayer', () => ({
  ensureFeePayer: async (_key: undefined, how?: { passive: boolean }) =>
    how?.passive && !mockSpending ? null : { publicKey: () => 'GSPENDING' },
  peekFeePayerAddress: () => mockSpending,
  peekFeePayerSecret: () => (mockSpending && mockOpen ? 'S' : null),
  getFeePayerMode: () => 'prf-raw',
  hasNoPasskeyHere: () => mockWords,
  isFeePayerPrfDowngrade: () => mockKey.downgraded,
  spendingKeyOnlyHere: () => mockKey.onlyHere,
  KEY_ONLY_HERE: jest.requireActual('@/lib/feePayer').KEY_ONLY_HERE,
  keyOnlyHereText: () => jest.requireActual('@/lib/feePayer').KEY_ONLY_HERE,
  getFeePayerDiagnostics: () => ({}),
}))
jest.mock('@/lib/passkeySigner', () => ({ buildSignAuthEntry: () => jest.fn(), getFeePayerKeypair: () => ({}) }))
let mockNetwork: 'testnet' | 'mainnet' = 'testnet'
jest.mock('@/lib/network', () => ({ ...jest.requireActual('@/lib/network'), getNetworkName: () => mockNetwork }))
/** How the wallet is set up on mainnet, once it has been read there. */
let mockSetup: () => Promise<string> = async () => 'this-website'
jest.mock('@/lib/walletDeployment', () => ({
  ensureWalletDeployed: async () => {},
  getWalletSetup: () => mockSetup(),
  ANOTHER_PASSKEY_MESSAGE: "This browser's passkey is not one of this wallet's passkeys.",
  otherSettingsMessage: (address: string) => `Do not send money to ${address}.`,
}))
jest.mock('@/lib/testMoney', () => ({ isEmptyTestAccount: async () => false, fillTestAccount: async () => {} }))
jest.mock('@/lib/horizonSeen', () => ({ seenByHorizon: async () => {} }))
let mockOld: { network: string; address: string; xlm: string }[] = []
const mockBringOver = jest.fn(async () => 'hash')
jest.mock('@/lib/oldMoney', () => ({ moneyAtOldAddresses: async () => mockOld, bringOver: (...asked: unknown[]) => mockBringOver(...(asked as [])) }))
jest.mock('@/lib/sweepContractBalance', () => ({ sweepContractBalance: async () => 'hash' }))
jest.mock('@/lib/moveToSpending', () => ({ loadSpendingAccount: async () => ({}), moveAssetToSpending: async () => 'hash' }))
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({ deploy: jest.fn() }) }))
jest.mock('@veil/events', () => ({ createActivityFeed: () => ({ stop: () => {} }) }))
jest.mock('@/hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('@/hooks/usePrivacyRecoveryNotice', () => ({ usePrivacyRecoveryNotice: () => false }))
jest.mock('@/components/ConnectDAppModal', () => ({ ConnectDAppModal: () => null }))
jest.mock('@/components/WalletConnectApprovalModal', () => ({ WalletConnectApprovalModal: () => null }))
jest.mock('@/components/DepositModal', () => ({ DepositModal: () => null }))
jest.mock('@/components/PrivateBalanceCard', () => ({ PrivateBalanceCard: () => null }))
jest.mock('@/components/StealthSweepCard', () => ({ StealthSweepCard: () => null }))

/** Stands in for the line in lib/yield/openToAll.ts. Closed to the public, unless a test opens it. */
const mockLine = { open: false }
jest.mock('@/lib/yield/openToAll', () => ({
  get MAINNET_OPEN_TO_ALL() {
    return mockLine.open
  },
}))

import ActivityPage from '../../app/activity/page'
import Home from '../../app/dashboard/page'
import { keepPhraseKey } from '../../lib/phraseSigner'
import { forgetHome, homeOf, updateHome } from '../../lib/homeSnapshot'
import { depositLimits } from '../../lib/yield/open'

const router = jest.requireMock('next/navigation').useRouter()
const USDC = { code: 'USDC', issuer: 'GISSUER', balance: '20.0000000' }
const priced = { quotes: { XLM: { price: 0.1, at: Date.now() }, 'USDC:GISSUER': { price: 1, at: Date.now() } } }

// The payment's own sheet is a <dialog>, which jsdom does not open.
HTMLDialogElement.prototype.showModal = function showModal() { this.open = true }

let visit = 0
let wallet = ''
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  forgetHome()
  wallet = `wallet-${++visit}`
  localStorage.setItem('invisible_wallet_address', wallet)
  sessionStorage.setItem('invisible_wallet_address', wallet)
  mockSpending = 'GSPENDING'
  mockOpen = true
  mockKey = { downgraded: false, onlyHere: false }
  mockWords = false
  mockOld = []
  mockNetwork = 'testnet'
  mockLine.open = false
  answer = { parts: {}, complete: true }
  router.replace.mockClear()
})

const open = async (Page: () => React.ReactElement) => {
  const view = render(<Page />)
  await act(async () => {})
  return view
}
const total = () => document.querySelector('[data-testid="home-total"]')?.textContent
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }))
  await act(async () => {})
}

it('says when money came to a spending address of before, and brings it over', async () => {
  mockOld = [{ network: 'testnet', address: 'GBEFORE', xlm: '25.0000000' }]
  await open(Home)
  expect(screen.getByText(/25 XLM arrived at/).textContent).toContain('GBEFORE')
  await press('Bring it to your spending account')
  expect(mockBringOver).toHaveBeenCalledWith(mockOld[0], 'GSPENDING')
  expect(screen.queryByText(/XLM arrived at/)).toBeNull()
})

describe('Home of a wallet that came back with its 12 words', () => {
  beforeEach(() => {
    mockWords = true
    answer = { parts: { contractXlm: 3, contractAssets: [USDC], spendingXlm: 5, spendingAssets: [], ...priced }, complete: true }
  })

  // Breaks: it promises a passkey prompt to somebody who has no passkey here.
  it('says that the words approve the move', async () => {
    keepPhraseKey(new Uint8Array(32).fill(1))
    await open(Home)
    expect(screen.getByText(/Your 12 words approve it/)).toBeTruthy()
    expect(screen.queryByText(/You will be asked for your passkey/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Move to spending wallet' })).toBeTruthy()
  })

  // Breaks: after a lock its buttons can only fail, and nothing says how to go on.
  it('asks for the words again after a lock, in place of buttons that would only fail', async () => {
    await open(Home)
    expect(screen.getByText(/20.* USDC.*3.* XLM.*own address/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull()
    router.push.mockClear()
    await press('Type my 12 words')
    expect(router.push).toHaveBeenCalledWith('/recover')
  })

  it('says nothing of words to a wallet with a passkey', async () => {
    mockWords = false
    await open(Home)
    expect(screen.queryByText(/12 words/)).toBeNull()
    expect(screen.getByText(/You will be asked for your passkey/)).toBeTruthy()
  })
})

describe('Home’s panel about idle USDC', () => {
  const panel = () => screen.getByRole('heading', { name: 'Earn on dollars you are not spending' }).parentElement!.textContent!

  it('says on mainnet how much, through what, and that it can be lost, while it is open', async () => {
    mockNetwork = 'mainnet'
    mockLine.open = true
    await open(Home)
    const { least, most } = depositLimits('mainnet')!
    expect(panel()).toContain(`Lend ${least / 10_000_000n} to ${most / 10_000_000n} USDC at a time through a Blend pool and earn interest.`)
    expect(panel()).toContain('another team’s contracts, and your USDC can be lost.')
  })

  it('says new deposits are closed, and that money can still come out, while it is closed to the public', async () => {
    mockNetwork = 'mainnet'
    mockLine.open = false
    await open(Home)
    expect(panel()).toContain('New deposits are closed for now. If you have lent USDC, it is in Earn, and you can take it out.')
  })
})

describe('Home’s notice about a spending key made without PRF', () => {
  // Breaks: a person whose key is lost with this browser's data reads that it stays theirs.
  it('says that a random key is only in this browser, and not that other devices have it', async () => {
    mockKey = { downgraded: true, onlyHere: true }
    await open(Home)
    const text = document.body.textContent
    expect(text).toContain('The key to your spending account is kept only in this browser. If its data is cleared,')
    expect(text).not.toContain('Every device')
    expect(text).not.toContain('it stays yours')
  })

  // Breaks: only the session that made the key says so, and every later one is silent.
  it('says it in later sessions too, until it is put away for that session', async () => {
    mockKey = { downgraded: false, onlyHere: true }
    const first = await open(Home)
    expect(document.body.textContent).toContain('kept only in this browser')
    await press('Dismiss')
    expect(document.body.textContent).not.toContain('kept only in this browser')
    first.unmount()
    await open(Home)
    expect(document.body.textContent).not.toContain('kept only in this browser')
  })

  it('still says of the older kind that every device can make it', async () => {
    mockKey = { downgraded: true, onlyHere: false }
    await open(Home)
    expect(document.body.textContent).toContain('Every device still derives that one too')
    expect(document.body.textContent).not.toContain('kept only in this browser')
  })
})

describe('Home', () => {
  it('shows a dash, not $0.00, while one of the two accounts has not been read', async () => {
    answer = { parts: { ...priced, spending: 'GSPENDING', contractXlm: 0, contractAssets: [] }, complete: false }
    await open(Home)
    expect(total()).toBe('—')
    expect(document.body.textContent).toContain('Your assets could not be read.')
    expect(document.body.textContent).not.toContain('No assets yet')
  })

  // Breaks: an old balance looks like a new one, and nobody says that there is no connection.
  it('says that there is no connection, and reads again by itself when there is one', async () => {
    const online = jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    answer = { parts: { ...priced, spending: 'GSPENDING', contractXlm: 0, contractAssets: [], spendingXlm: 5, spendingAssets: [], balancesAt: Date.now() - 60_000 }, complete: false }
    await open(Home)
    expect(screen.getByText(/^You’re offline\. Not updated since /)).toBeTruthy()

    online.mockReturnValue(true)
    answer = { parts: { spendingXlm: 7 }, complete: true }
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(screen.queryByText(/offline/)).toBeNull()
    expect(homeOf(wallet).spendingXlm).toBe(7)
    online.mockRestore()
  })

  it('says an empty wallet is worth nothing once both have been', async () => {
    mockNetwork = 'mainnet'
    answer = {
      parts: { ...priced, spending: 'GSPENDING', spendingXlm: 0, spendingAssets: [], contractXlm: 0, contractAssets: [], balancesAt: Date.now() },
      complete: true,
    }
    await open(Home)
    expect(total()).toBe('$0.00')
  })

  // Breaks: somebody sent here to try things believes they were given a thousand dollars.
  it('never says dollars of test money', async () => {
    answer = {
      parts: { ...priced, spending: 'GSPENDING', spendingXlm: 9_990, spendingAssets: [USDC], contractXlm: 10, contractAssets: [], balancesAt: Date.now() },
      complete: true,
    }
    await open(Home)
    expect(total()).toBe('10,000 XLM')
    expect(screen.getByText('Test money, no value')).toBeTruthy()
    const text = document.body.textContent!
    expect(text).not.toContain('Total balance')
    expect(text).not.toMatch(/\$\d/)
    expect(text).toContain('20 USDC')
    expect(screen.queryByRole('button', { name: 'Add money' })).toBeNull()
  })

  it('counts money that moved to the spending account once, even when the next read fails', async () => {
    mockNetwork = 'mainnet'
    const before = { spending: 'GSPENDING', spendingXlm: 1, spendingAssets: [], contractXlm: 1000, contractAssets: [USDC] }
    answer = { parts: { ...priced, ...before, balancesAt: Date.now() }, complete: true }
    await open(Home)
    expect(total()).toBe('$120.10')

    answer = { parts: { spendingXlm: 1001 }, complete: false }
    await press('Move to spending wallet')
    expect(total()).toBe('$120.10')

    answer = { parts: { spendingAssets: [USDC] }, complete: false }
    await press(/^Move 20.* USDC to spending wallet$/)
    expect(total()).toBe('$120.10')
    expect(screen.queryByRole('button', { name: /to spending wallet/ })).toBeNull()
  })

  // Breaks: the browser asks about notifications, which Veil does not send, seconds after a wallet is made.
  it('sets up the offline page, and asks for no permission', async () => {
    const requestPermission = jest.fn(async () => 'default')
    const register = jest.fn(async () => ({}))
    Object.assign(window, { Notification: { permission: 'default', requestPermission } })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } })
    answer = {
      parts: { activity: [{ id: 'paid', type: 'received', amount: '5', asset: 'XLM', counterparty: 'GFRIEND', timestamp: 1 }] },
      complete: true,
    }
    await open(Home)
    expect(document.body.textContent).toContain('Received')
    expect(register).toHaveBeenCalledWith('/sw.js')
    expect(requestPermission).not.toHaveBeenCalled()
    Reflect.deleteProperty(window, 'Notification')
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })

  // Breaks: the other screens send somebody to a button on Home that is not there.
  it('offers to open the spending account when only its address is known here', async () => {
    mockOpen = false
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as unknown as typeof fetch
    await open(Home)
    expect(screen.getByText('Your spending account is not open yet')).toBeTruthy()
    mockOpen = true
    await press('Set up fee-payer')
    expect(screen.queryByText('Your spending account is not open yet')).toBeNull()
  })

  it('keeps the way to set up the spending account, and says why, when the faucet fails', async () => {
    mockSpending = null
    global.fetch = jest.fn(async () => ({ ok: false, status: 502 })) as unknown as typeof fetch
    await open(Home)
    await press('Set up fee-payer')
    expect(document.body.textContent).toContain('Friendbot failed')
    expect(screen.getByRole('button', { name: 'Set up fee-payer' })).toBeTruthy()
  })
})

describe("money in the wallet's own address, on mainnet", () => {
  const HELD = { code: 'USDC', issuer: 'GISSUER', balance: '0.9998700' }
  const holding = (contractXlm: number, contractAssets: unknown[]) => ({
    parts: { ...priced, spending: 'GSPENDING', spendingXlm: 20, spendingAssets: [], contractXlm, contractAssets, balancesAt: Date.now() },
    complete: true,
  })
  const PHONE =
    "0.99987 USDC and 1.0097655 XLM are in this wallet's own address. The Veil app on Android set this wallet up on Stellar, " +
    'so only the app can move money out of it. Open it on your phone and tap Send. Your balance here counts this too.'
  const moves = () => screen.queryAllByRole('button', { name: /to spending wallet/ })
  beforeEach(() => {
    mockNetwork = 'mainnet'
    mockSetup = async () => 'this-website'
    answer = holding(1.0097655, [HELD])
  })

  it('is offered to be moved by a wallet made on this website', async () => {
    await open(Home)
    expect(moves()).toHaveLength(2)
    expect(document.body.textContent).not.toContain('phone')
  })

  // Breaks: two buttons that can only fail, for everybody whose wallet was made in the app.
  it('is said to be for the phone when the wallet was made in the Android app, with no button to move it', async () => {
    mockSetup = async () => 'android-app'
    await open(Home)
    expect(moves()).toEqual([])
    expect(screen.getByRole('heading', { name: 'Money to use from your phone' }).parentElement?.textContent).toContain(PHONE)
    expect(total()).toBe('$3.10')
  })

  it('is said once, and again when the amounts have changed', async () => {
    mockSetup = async () => 'android-app'
    const first = await open(Home)
    await press('Dismiss')
    expect(document.body.textContent).not.toContain('from your phone')
    first.unmount()
    const second = await open(Home)
    expect(document.body.textContent).not.toContain('from your phone')
    second.unmount()
    answer = holding(1.0097655, [{ ...HELD, balance: '1.9997400' }])
    await open(Home)
    expect(document.body.textContent).toContain('1.99974 USDC and 1.0097655 XLM are in')
  })

  it.each([
    ['another-passkey', "0.99987 USDC is in this wallet's own address. This browser's passkey is not one of this wallet's passkeys."],
    ['other-settings', "0.99987 USDC is in this wallet's own address. Do not send money to "],
  ])('has no button either when the wallet is %s, and says why', async (setup, words) => {
    mockSetup = async () => setup
    answer = holding(0, [HELD])
    await open(Home)
    expect(moves()).toEqual([])
    expect(document.body.textContent).toContain(words)
    expect(document.body.textContent).not.toContain('phone')
  })

  // Breaks: a button for a wallet that perhaps only the Veil app can move money out of.
  it('offers nothing until the wallet has been read, nor while Stellar does not answer', async () => {
    let answerWith!: (setup: string) => void
    mockSetup = () => new Promise((resolve) => { answerWith = resolve })
    await open(Home)
    expect(moves()).toEqual([])
    expect(document.body.textContent).not.toContain('own address')
    await act(async () => answerWith('unknown'))
    expect(moves()).toEqual([])
    cleanup()
    mockSetup = async () => 'not-set-up'
    await open(Home)
    expect(moves()).toHaveLength(2)
  })

  // Breaks: on testnet a press asks for the passkey, and then fails for a wallet that was made in the app.
  it('has no button on testnet either for a wallet made in the Android app, or while nobody knows', async () => {
    mockNetwork = 'testnet'
    mockSetup = async () => 'android-app'
    const { unmount } = await open(Home)
    expect(moves()).toEqual([])
    expect(screen.getByRole('heading', { name: 'Money to use from your phone' })).toBeTruthy()
    unmount()
    mockSetup = async () => 'unknown'
    await open(Home)
    expect(moves()).toEqual([])
  })
})

// Breaks: money for an invoice reads "Received" from an address nobody knows.
it.each([['Home', Home], ['Activity', ActivityPage]])('%s shows money to a deposit address under its name, and from whom', async (_page, Page) => {
  const from = 'G' + 'A'.repeat(54) + 'Z'
  const row = { id: 'd-1', type: 'received', amount: '5', asset: 'USDC', counterparty: from, timestamp: 1_797_000_000, hash: 'ab'.repeat(32) }
  answer = { parts: { activity: [{ ...row, deposit: 'Invoice 104' }, { ...row, id: 'w-2' }] }, complete: true }
  // As from an earlier visit: Activity opens with what Home remembered.
  homeOf(wallet)
  updateHome(wallet, answer.parts)
  await open(Page)
  const rows = screen.getAllByRole('button', { name: /5 USDC$|5 USDC.*20\d\d$/ })
  expect(rows.map((one) => one.textContent)).toEqual([
    expect.stringMatching(/^Invoice 104From GAAAAA…AAAAAZ/),
    expect.stringMatching(/^ReceivedGAAAAA…AAAAAZ/),
  ])
})

// Breaks: the payer's own screens throw at an address the Stellar SDK does not know, or hide who was paid.
it.each([['Home', Home], ['Activity', ActivityPage]])('%s shows a payment to a deposit address, and all of it when it is opened', async (_page, Page) => {
  const shop = StrKey.encodeContract(Buffer.alloc(32, 3))
  const to = encodeMuxedContract(shop, 104n)
  answer = { parts: { activity: [{ id: 'op-1', type: 'sent', amount: '5.0000000', asset: 'XLM', counterparty: to, timestamp: 1_797_000_000, hash: 'ab'.repeat(32) }] }, complete: true }
  homeOf(wallet)
  updateHome(wallet, answer.parts)
  await open(Page)
  fireEvent.click(screen.getByRole('button', { name: /^Sent.*5 XLM/ }))
  const sheet = within(await screen.findByRole('dialog'))
  expect(sheet.getByText('To').nextElementSibling!.textContent).toBe(to)
  expect(sheet.getByText('The wallet it pays').nextElementSibling!.textContent).toBe(`${shop.slice(0, 8)}…${shop.slice(-6)}`)
})

describe('Activity', () => {
  it('sends a locked wallet to the lock screen', async () => {
    sessionStorage.clear()
    await open(ActivityPage)
    expect(router.replace).toHaveBeenCalledWith('/lock')
  })

  it('tells a history it could not read from an empty one', async () => {
    const { unmount } = await open(ActivityPage)
    expect(homeOf(wallet).activity).toBeNull()
    expect(document.body.textContent).toContain('Your activity could not be read.')
    unmount()

    answer = { parts: { activity: [] }, complete: true }
    await open(ActivityPage)
    expect(document.body.textContent).toContain('Nothing yet.')
  })
})
