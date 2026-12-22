/** Withdraw, Bulk payout, Pay per use and Bills: a payment that may have been made is not called failed, nor offered again. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: async () => {} }))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
const mockAnchorStatus = jest.fn()
jest.mock('../../lib/sep24', () => ({
  ...jest.requireActual('../../lib/sep24'),
  discoverAnchorInfo: async () => ({ transferServerUrl: 'https://anchor.example', webAuthEndpoint: '', networkPassphrase: '', homeDomain: '' }),
  getSep10Jwt: async () => 'jwt',
  initiateWithdraw: async () => ({ id: 'w1', url: 'about:blank' }),
  getTransactionStatus: () => mockAnchorStatus(),
}))
const mockPayAndFetch = jest.fn()
const mockOffer = { amount: '100000', payTo: 'G-SHOP', asset: 'C-USDC', maxTimeoutSeconds: 60 }
jest.mock('../../lib/payPerUse', () => ({
  ...jest.requireActual('../../lib/payPerUse'),
  spendingUnits: async () => 1_000_000n,
  checkPrice: async () => ({ kind: 'priced', offer: mockOffer, description: null }),
  payAndFetch: () => mockPayAndFetch(),
}))
const mockPayBill = jest.fn()
const mockBillStatus = jest.fn()
jest.mock('../../lib/ngn', () => ({
  ...jest.requireActual('../../lib/ngn'),
  isNairaNetwork: () => true,
  isNairaVerified: () => true,
  getCustomerRef: () => 'customer-1',
  getOnrampRate: async () => 1_000,
  payBill: () => mockPayBill(),
  getBillStatus: () => mockBillStatus(),
}))
const horizon = { loadAccount: jest.fn(), submitTransaction: jest.fn() }
const soroban = { getAccount: jest.fn(), simulateTransaction: jest.fn(), sendTransaction: jest.fn(), getTransaction: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return {
    ...actual,
    Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) },
    rpc: { ...actual.rpc, Server: jest.fn(() => soroban), assembleTransaction: (tx: unknown) => ({ build: () => tx }) },
  }
})

import BillsPage from '../../app/bills/page'
import BulkPayoutPage from '../../app/bulk-payout/page'
import PayPerUsePage from '../../app/pay-per-use/page'
import WithdrawPage from '../../app/withdraw/page'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const spending = Keypair.random()
const PAYEE = Keypair.random().publicKey()
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = async (name: string | RegExp) => {
  await waitFor(() => expect(button(name).disabled).toBe(false))
  await act(async () => { fireEvent.click(button(name)) })
}
const sentHash = () => horizon.submitTransaction.mock.calls[0][0].hash().toString('hex')

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', spending.secret())
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  horizon.loadAccount.mockImplementation(async () => Object.assign(new Account(spending.publicKey(), '1'), {
    balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }],
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  }))
  horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
  soroban.getAccount.mockImplementation(async () => new Account(spending.publicKey(), '1'))
  soroban.simulateTransaction.mockResolvedValue({})
  soroban.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'ab'.repeat(32) })
  jest.useFakeTimers({ advanceTimers: true })
})
afterEach(() => {
  cleanup()
  jest.useRealTimers()
})

describe('Withdraw', () => {
  const pay = async () => {
    mockAnchorStatus.mockResolvedValue({ id: 'w1', status: 'pending_user_transfer_start', withdraw_anchor_account: PAYEE, withdraw_memo: '7', withdraw_memo_type: 'id', amount_in: '5' })
    render(<WithdrawPage />)
    await screen.findByRole('option', { name: /50\.0000 available/ })
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '5' } })
    fireEvent.change(screen.getByPlaceholderText('testanchor.stellar.org'), { target: { value: 'anchor.example' } })
    await press('Continue')
    await act(async () => { await jest.advanceTimersByTimeAsync(4_100) })
    await press('Approve & send')
  }

  // Breaks: "Try again" starts a new withdrawal, and pays it, while the first may have been paid.
  it('waits for the anchor when the network did not answer, and links the payment', async () => {
    await pay()
    await screen.findByText('Payment sent, not confirmed yet')
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(sentHash())
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    mockAnchorStatus.mockResolvedValue({ id: 'w1', status: 'completed' })
    await act(async () => { await jest.advanceTimersByTimeAsync(4_100) })
    await screen.findByText('Withdrawal complete')
  })

  it('says it failed when Stellar refused it', async () => {
    horizon.submitTransaction.mockRejectedValue(Object.assign(new Error('Refused'), { response: { status: 400 } }))
    await pay()
    await screen.findByText('Something went wrong')
    expect(button('Try again')).toBeTruthy()
  })
})

describe('Bulk payout', () => {
  const payOut = async (row: string) => {
    render(<BulkPayoutPage />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: `recipient,amount,asset,issuer,memo\n${row}` } })
    await press('Validate rows')
    await press(/^Sign & send 1/)
  }

  // Breaks: a row that may have been paid reads as failed, and is put in the next list.
  it('does not call a row failed when the network did not answer', async () => {
    await payOut(`${PAYEE},1,XLM,,`)
    const said = await screen.findByText(/Not confirmed/)
    expect(said.textContent).toContain(sentHash())
    expect(said.textContent).toContain('before you pay this row again')
  })

  it('asks again when a look at a sent row fails', async () => {
    soroban.getTransaction.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({ status: 'SUCCESS' })
    await payOut(`CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5,1,XLM,,`)
    await act(async () => { await jest.advanceTimersByTimeAsync(1_100) })
    await screen.findByText('1 of 1 sent')
  })
})

describe('Pay per use', () => {
  const pay = async () => {
    render(<PayPerUsePage />)
    await press('Check the price')
    await press(/^Pay 0\.01/)
  }
  const paid = { offer: mockOffer, settlement: { success: true, transaction: 'ab'.repeat(32) } }

  // Breaks: the answer to a payment cannot be read, and the same payment is offered again as if nothing was paid.
  it('is paid when only the answer could not be read', async () => {
    mockPayAndFetch.mockResolvedValue({ response: { status: 200, text: async () => { throw new TypeError('network error') } }, paid })
    await pay()
    await screen.findByText(/^Paid 0\.01 USDC\. Its answer could not be read\./)
    expect(screen.queryByRole('button', { name: /^Pay 0\.01/ })).toBeNull()
  })

  it('may be paid when no answer came at all', async () => {
    mockPayAndFetch.mockResolvedValue({ response: null, paid: { ...paid, settlement: null } })
    await pay()
    await screen.findByText(/^The payment was sent, but the server did not confirm it\./)
    expect(screen.queryByRole('button', { name: /^Pay 0\.01/ })).toBeNull()
  })
})

describe('Bills', () => {
  // Breaks: a second order is made, and paid, while the first may have been paid.
  it('follows the order when the network did not answer, and does not offer to pay again', async () => {
    mockPayBill.mockResolvedValue({ id: 'order-0001', wallet: PAYEE })
    mockBillStatus.mockResolvedValue({ status: 'pending' })
    render(<BillsPage />)
    await act(async () => { await jest.advanceTimersByTimeAsync(10) })
    fireEvent.change(screen.getByTestId('airtime-phone-input'), { target: { value: '08035124471' } })
    fireEvent.change(screen.getByTestId('airtime-amount-input'), { target: { value: '1000' } })
    fireEvent.click(button('xlm'))
    await act(async () => { await jest.advanceTimersByTimeAsync(10) })
    await press(/^Continue/)
    await press(/^Pay|^Confirm|^Buy|^Send/)
    await waitFor(() => expect(horizon.submitTransaction).toHaveBeenCalledTimes(1))
    await screen.findByText('Sending your top-up')
    await act(async () => { await jest.advanceTimersByTimeAsync(130_000) })
    await screen.findByTestId('airtime-unconfirmed-screen')
    expect(screen.getByText(/the network has not confirmed it/)).toBeTruthy()
    expect(screen.queryByText(/left this wallet/)).toBeNull()
  })
})
