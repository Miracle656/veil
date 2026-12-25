/** Airtime top-ups paid from the allowance (app/settings/agent): one that falls due is paid once. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
const mockPayBill = jest.fn()
jest.mock('../../lib/ngn', () => ({
  ...jest.requireActual('../../lib/ngn'),
  isNairaNetwork: () => true,
  isNairaVerified: () => true,
  getCustomerRef: () => 'customer-1',
  getOnrampRate: async () => 1_000,
  payBill: () => mockPayBill(),
}))
const mockDraw = jest.fn()
jest.mock('../../lib/allowanceSpend', () => ({
  spendFromAllowance: async (_input: unknown, _spender: unknown, _net: unknown, onSending?: (hash: string) => void) => {
    onSending?.('ab'.repeat(32))
    return mockDraw()
  },
}))
jest.mock('../../lib/allowances', () => ({
  ...jest.requireActual('../../lib/allowances'),
  fetchAllowances: async () => [{ amount: 50_000_000n, expiry: null, status: 'active' }],
}))
/** What Horizon was asked, in order. */
const asked: string[] = []
const horizon = {
  loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn(),
  transactions: () => ({ transaction: (hash: string) => ({ call: async () => { asked.push(`has ${hash}`) } }) }),
}
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import AssistantAllowancePage from '../../app/settings/agent/page'
import { afterSuccess, loadPlans, savePlans } from '../../lib/assistantTopUp'
import { getUsdcIssuer } from '../../lib/network'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import { TX_NOT_SEEN_MESSAGE } from '../../lib/walletInvoke'
import { walletSession } from '../../lib/walletStorage'

const WALLET = 'C' + 'A'.repeat(55)
const DAY = 86_400_000
const spending = Keypair.random()
const SHOP = Keypair.random().publicKey()
const plan = () => loadPlans(localStorage, WALLET)[0]
const load = async () => {
  cleanup()
  await act(async () => { render(<AssistantAllowancePage />) })
}

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('veil_signer_secret', spending.secret())
  savePlans(localStorage, WALLET, [
    { id: 'p1', phone: '08035124471', network: 'MTN', amountNgn: 100, everyDays: 30, nextRunAt: Date.now() - DAY, lastRunAt: Date.now() - 31 * DAY },
  ])
  mockPayBill.mockResolvedValue({ id: 'order-0001', wallet: SHOP })
  mockDraw.mockResolvedValue('ab'.repeat(32))
  asked.length = 0
  horizon.loadAccount.mockImplementation(async () => asked.push('account') && Object.assign(new Account(spending.publicKey(), '1'), {
    balances: [
      { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: getUsdcIssuer(), balance: '5.0000000', limit: '1000' },
    ],
    subentry_count: 1, num_sponsoring: 0, num_sponsored: 0,
  }))
  horizon.submitTransaction.mockResolvedValue({ hash: 'cd'.repeat(32) })
})
afterEach(cleanup)

it('pays one that is due, and counts the next from now', async () => {
  await load()
  await screen.findByText(/^Paid ₦100/)
  expect(plan()).toMatchObject({ lastOrderId: 'order-0001' })
  expect(plan().lastProblem).toBeUndefined()
  // Breaks: the payment is built from the account as it was before the draw, and Stellar refuses it.
  expect(asked.slice(asked.indexOf(`has ${'ab'.repeat(32)}`))).toEqual([`has ${'ab'.repeat(32)}`, 'account'])
  expect(asked).toContain(`has ${'ab'.repeat(32)}`)
})

// Breaks: a payment that may have gone through is called failed, and made again the next day.
it('does not pay it again the next day when the payment was not confirmed', async () => {
  horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
  await load()
  const said = await screen.findByText(/^The airtime payment of 0\.1.* USDC was sent, but it is not confirmed yet\./)
  expect(said.textContent).not.toMatch(/failed|still there/)
  expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(horizon.submitTransaction.mock.calls[0][0].hash().toString('hex'))
  expect(plan().nextRunAt).toBeGreaterThan(Date.now() + 29 * DAY)
})

it('does not draw again the next day when the draw was not confirmed', async () => {
  mockDraw.mockRejectedValue(new UnconfirmedTransactionError('No answer', 'ef'.repeat(32), null))
  await load()
  await screen.findByText(/^The network did not confirm that 0\.1.* USDC moved from the allowance/)
  expect(horizon.submitTransaction).not.toHaveBeenCalled()
  expect(plan().nextRunAt).toBeGreaterThan(Date.now() + 29 * DAY)
})

it('tries again the next day when it was refused', async () => {
  mockDraw.mockRejectedValue(new Error('Refused'))
  await load()
  await screen.findByText('Refused')
  expect(plan().nextRunAt).toBeLessThan(Date.now() + 2 * DAY)
})

// Breaks: the plan is still due after a reload, and is paid twice.
it('is not paid again when the page is loaded while it is being paid', async () => {
  horizon.submitTransaction.mockReturnValue(new Promise(() => {}))
  await load()
  await waitFor(() => expect(horizon.submitTransaction).toHaveBeenCalledTimes(1))
  await load()
  await screen.findByText(/Veil was closed while this was being paid/)
  expect(mockPayBill).toHaveBeenCalledTimes(1)
  expect(horizon.submitTransaction).toHaveBeenCalledTimes(1)
})

// Breaks: a plan nothing was drawn for waits a whole period.
it('is still due when the page is closed before anything was drawn', async () => {
  mockPayBill.mockReturnValue(new Promise(() => {}))
  await load()
  await waitFor(() => expect(mockPayBill).toHaveBeenCalledTimes(1))
  expect(plan().nextRunAt).toBeLessThan(Date.now())
  mockPayBill.mockResolvedValue({ id: 'order-0002', wallet: SHOP })
  await load()
  await screen.findByText(/^Paid ₦100/)
  expect(mockDraw).toHaveBeenCalledTimes(1)
})

it('tries again the next day when the draw can no longer go through', async () => {
  mockDraw.mockRejectedValue(new UnconfirmedTransactionError(TX_NOT_SEEN_MESSAGE, 'ef'.repeat(32), null, true))
  await load()
  await screen.findByText(TX_NOT_SEEN_MESSAGE)
  expect(screen.queryByText(/may have moved/)).toBeNull()
  expect(plan().nextRunAt).toBeLessThan(Date.now() + 2 * DAY)
})

// Breaks: two windows that start at once both draw, or the one that stops brings the date forward.
it.each([
  ['is being drawn', () => mockPayBill.mockResolvedValue({ id: 'order-0002', wallet: SHOP })],
  ['is being drawn, and this one fails first', () => mockPayBill.mockRejectedValue(new Error('No answer'))],
])('leaves it to another window where it %s', async (_case, arrange) => {
  let answer: () => void = () => {}
  mockPayBill.mockImplementation(() => new Promise((resolve, reject) => {
    answer = () => { arrange(); mockPayBill().then(resolve, reject) }
  }))
  await load()
  await waitFor(() => expect(mockPayBill).toHaveBeenCalledTimes(1))
  const paid = afterSuccess(plan(), Date.now(), 'order-0009')
  savePlans(localStorage, WALLET, [paid])
  await act(async () => { answer() })
  await screen.findByRole('alert')
  expect(mockDraw).not.toHaveBeenCalled()
  expect(plan()).toEqual(paid)
})

// Breaks: the date from before another window paid it is written back, and it is paid twice.
it.each(['Add this top-up', 'Remove'])('keeps what another window paid when "%s" is pressed here', async (pressed) => {
  const [first] = loadPlans(localStorage, WALLET)
  const waiting = { ...first, nextRunAt: Date.now() + 1_000 }
  const other = { ...waiting, id: 'p2', phone: '08035124472' }
  savePlans(localStorage, WALLET, [other, waiting])
  await load()
  const paid = afterSuccess(waiting, Date.now(), 'order-0009')
  savePlans(localStorage, WALLET, [other, paid])
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '08035124473' } })
  await waitFor(() => expect((screen.getAllByRole('button', { name: pressed })[0] as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getAllByRole('button', { name: pressed })[0])
  const now = loadPlans(localStorage, WALLET)
  expect(now.find((p) => p.id === 'p1')).toEqual(paid)
  expect(now).toHaveLength(pressed === 'Remove' ? 1 : 3)
})
