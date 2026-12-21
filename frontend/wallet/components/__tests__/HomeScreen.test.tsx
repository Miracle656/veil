/**
 * Home and Activity through their real pages: what they say about money and
 * payments that could not be read, and about money that has just moved. What
 * the network answers is put straight into Home's snapshot.
 */
import { TextDecoder, TextEncoder } from 'util'

Object.assign(globalThis, { TextEncoder, TextDecoder })

import * as React from 'react'

Object.assign(globalThis, { React })

import { act, fireEvent, render, screen } from '@testing-library/react'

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
jest.mock('@/lib/feePayer', () => ({
  ensureFeePayer: async (_key: undefined, how?: { passive: boolean }) =>
    how?.passive && !mockSpending ? null : { publicKey: () => 'GSPENDING' },
  peekFeePayerAddress: () => mockSpending,
  isFeePayerPrfDowngrade: () => false,
  getFeePayerDiagnostics: () => ({}),
}))
jest.mock('@/lib/passkeySigner', () => ({ buildSignAuthEntry: () => jest.fn(), getFeePayerKeypair: () => ({}) }))
jest.mock('@/lib/walletDeployment', () => ({ ensureWalletDeployed: async () => {} }))
jest.mock('@/lib/sweepContractBalance', () => ({ sweepContractBalance: async () => 'hash' }))
jest.mock('@/lib/moveToSpending', () => ({ moveAssetToSpending: async () => 'hash' }))
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({ deploy: jest.fn() }) }))
jest.mock('@veil/events', () => ({ createActivityFeed: () => ({ stop: () => {} }) }))
jest.mock('@/hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('@/hooks/usePrivacyRecoveryNotice', () => ({ usePrivacyRecoveryNotice: () => false }))
jest.mock('@/components/ConnectDAppModal', () => ({ ConnectDAppModal: () => null }))
jest.mock('@/components/WalletConnectApprovalModal', () => ({ WalletConnectApprovalModal: () => null }))
jest.mock('@/components/DepositModal', () => ({ DepositModal: () => null }))
jest.mock('@/components/PrivateBalanceCard', () => ({ PrivateBalanceCard: () => null }))
jest.mock('@/components/StealthSweepCard', () => ({ StealthSweepCard: () => null }))

import ActivityPage from '../../app/activity/page'
import Home from '../../app/dashboard/page'
import { forgetHome, homeOf } from '../../lib/homeSnapshot'

const router = jest.requireMock('next/navigation').useRouter()
const USDC = { code: 'USDC', issuer: 'GISSUER', balance: '20.0000000' }
const priced = { quotes: { XLM: { price: 0.1, at: Date.now() }, 'USDC:GISSUER': { price: 1, at: Date.now() } } }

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

describe('Home', () => {
  it('shows a dash, not $0.00, while one of the two accounts has not been read', async () => {
    answer = { parts: { ...priced, spending: 'GSPENDING', contractXlm: 0, contractAssets: [] }, complete: false }
    await open(Home)
    expect(total()).toBe('—')
    expect(document.body.textContent).toContain('Your assets could not be read.')
    expect(document.body.textContent).not.toContain('No assets yet')
  })

  it('says an empty wallet is worth nothing once both have been', async () => {
    answer = {
      parts: { ...priced, spending: 'GSPENDING', spendingXlm: 0, spendingAssets: [], contractXlm: 0, contractAssets: [], balancesAt: Date.now() },
      complete: true,
    }
    await open(Home)
    expect(total()).toBe('$0.00')
  })

  it('counts money that moved to the spending account once, even when the next read fails', async () => {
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

  it('keeps the way to set up the spending account, and says why, when the faucet fails', async () => {
    mockSpending = null
    global.fetch = jest.fn(async () => ({ ok: false, status: 502 })) as unknown as typeof fetch
    await open(Home)
    await press('Set up fee-payer')
    expect(document.body.textContent).toContain('Friendbot failed')
    expect(screen.getByRole('button', { name: 'Set up fee-payer' })).toBeTruthy()
  })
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
