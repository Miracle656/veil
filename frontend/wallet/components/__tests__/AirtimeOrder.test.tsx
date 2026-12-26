/** Airtime: a paid order is told as it stands, stays in sight, and is asked about until its end is known. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
const mockPasskey = jest.fn()
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: () => mockPasskey() }))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
const mockBillStatus = jest.fn()
jest.mock('../../lib/ngn', () => ({
  ...jest.requireActual('../../lib/ngn'),
  isNairaNetwork: () => true,
  isNairaVerified: () => true,
  getCustomerRef: () => 'customer-1',
  getOnrampRate: async () => 1_000,
  payBill: async () => ({ id: 'order-0001', wallet: mockShop, status: 'initiated' }),
  getBillStatus: () => mockBillStatus(),
}))
const horizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import BillsPage from '../../app/bills/page'
import { getBillOrders } from '../../lib/billOrders'
import { walletSession } from '../../lib/walletStorage'

const mockShop = Keypair.random().publicKey()
const spending = Keypair.random()
const text = () => document.body.textContent!
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
const press = async (name: string | RegExp) => {
  await waitFor(() => expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}
const open = async () => {
  cleanup()
  render(<BillsPage />)
  await pass(10)
}
/** Pays ₦1,000 of airtime with XLM; the service then says `status`. */
const buy = async (status: string) => {
  mockBillStatus.mockResolvedValue({ status })
  await open()
  fireEvent.change(screen.getByTestId('airtime-phone-input'), { target: { value: '08035124471' } })
  fireEvent.change(screen.getByTestId('airtime-amount-input'), { target: { value: '1000' } })
  fireEvent.click(screen.getByRole('button', { name: 'xlm' }))
  await pass(10)
  await press(/^Continue/)
  await press(/^Pay/)
  await pass(100)
}

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('veil_signer_secret', spending.secret())
  mockPasskey.mockResolvedValue(undefined)
  horizon.loadAccount.mockImplementation(async () => Object.assign(new Account(spending.publicKey(), '1'), {
    balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }],
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  }))
  horizon.submitTransaction.mockImplementation(async (tx: { hash: () => Buffer }) => ({ hash: tx.hash().toString('hex') }))
  jest.useFakeTimers({ advanceTimers: true })
})
afterEach(() => {
  cleanup()
  jest.useRealTimers()
})

it.each([
  ['refund_pending', 'Your XLM is being sent back.'],
  ['cancel_requested', 'The order is being cancelled. Your XLM is not back yet.'],
  ['failed: number not found', 'Your XLM was sent. Veil does not know yet what became of it, and keeps asking.'],
  ['refund_failed', 'Your XLM was sent. Veil does not know yet what became of it, and keeps asking.'],
  ['processing', 'It is under way.'],
  ['unsuccessful', 'It is under way.'],
])('"%s" is told as it stands, without a promise', async (word, said) => {
  await buy(word)
  expect(text()).toContain(said)
  expect(text()).not.toMatch(/minute|automatic refund|is being returned|comes back|Airtime sent|airtime is sent|It came back/i)
  // It is asked about on, with the service's own word kept.
  const before = mockBillStatus.mock.calls.length
  await pass(300_000)
  expect(mockBillStatus.mock.calls.length).toBeGreaterThan(before + 20)
  expect(getBillOrders()).toMatchObject([{ status: word, txHash: horizon.submitTransaction.mock.calls[0][0].hash().toString('hex') }])
})

it('"refund completed" came back, and is no airtime', async () => {
  await buy('refund completed')
  expect(text()).toContain('It came back')
  expect(text()).toContain('Your XLM was sent back to your spending account.')
  expect(text()).not.toMatch(/airtime is sent|Airtime sent/)
})

it.each(['completed', 'Settled in treasury (completed)', 'settled', 'disbursed'])('"%s" is airtime that was sent', async (word) => {
  await buy(word)
  expect(text()).toContain('The airtime is sent')
})

it('is there when the page is opened again, instead of a blank form', async () => {
  await buy('refund_pending')
  await open()
  expect(text()).toContain('Your XLM is being sent back.')
  expect(screen.queryByTestId('airtime-phone-input')).toBeNull()
  mockBillStatus.mockResolvedValue({ status: 'refunded (failed)' })
  await pass(11_000)
  expect(text()).toContain('It came back')
  await press('Buy again')
  expect(screen.getByTestId('airtime-phone-input')).toBeTruthy()
  expect(text()).toContain('Refunded')
})

it('says so when the service does not answer, and goes on asking', async () => {
  await buy('processing')
  mockBillStatus.mockRejectedValue(new Error('offline'))
  await pass(41_000)
  expect(text()).toContain('Veil cannot ask how it stands just now. It keeps trying.')
  mockBillStatus.mockResolvedValue({ status: 'completed' })
  await pass(11_000)
  expect(text()).toContain('The airtime is sent')
})

it('keeps no order that was not paid', async () => {
  mockPasskey.mockRejectedValue(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
  await buy('pending')
  expect(getBillOrders()).toEqual([])
  expect(horizon.submitTransaction).not.toHaveBeenCalled()
})

it('promises neither a refund nor a time before it is paid', async () => {
  await open()
  expect(text()).not.toMatch(/refund|within minutes|instantly/i)
  fireEvent.change(screen.getByTestId('airtime-phone-input'), { target: { value: '08035124471' } })
  fireEvent.change(screen.getByTestId('airtime-amount-input'), { target: { value: '1000' } })
  await pass(10)
  await press(/^Continue/)
  expect(text()).toContain('Airtime cannot be taken back from a phone')
  expect(text()).not.toMatch(/refund|comes straight back/i)
})
