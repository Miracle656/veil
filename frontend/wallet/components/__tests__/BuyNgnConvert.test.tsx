/** Buying USDC with naira (app/buy-ngn): the swap at the end is offered again only when it is known not to have gone through. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, render, screen } from '@testing-library/react'
import { Account, Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
jest.mock('../../lib/feePayer', () => ({ ensureFeePayer: async () => null }))
const mockOrder = { orderId: 'order-1', amountStableCoin: 24, expiresAt: '2999-01-01T00:00:00Z', accountNumber: '1', bankName: 'B', accountName: 'N', amountNgn: 1, fee: 0 }
jest.mock('../../lib/ngn', () => ({
  ...jest.requireActual('../../lib/ngn'),
  isNairaNetwork: () => true,
  isNairaVerified: () => true,
  getCustomerRef: () => 'customer-1',
  getOnrampRate: async () => 1_000,
  loadOnrampOrder: () => mockOrder,
  getOnrampStatus: async () => ({ status: 'completed' }),
}))
const horizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn(), strictSendPaths: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import BuyWithNairaPage from '../../app/buy-ngn/page'
import { approveAutoConvert, shouldAutoConvert } from '../../lib/nairaAutoConvert'
import { rememberBuyWant } from '../../lib/nairaBuy'
import { walletSession } from '../../lib/walletStorage'

const spending = Keypair.random()

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('veil_signer_secret', spending.secret())
  rememberBuyWant('usdc')
  approveAutoConvert(mockOrder.orderId)
  horizon.loadAccount.mockImplementation(async () => Object.assign(new Account(spending.publicKey(), '1'), {
    balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }],
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  }))
  horizon.strictSendPaths.mockReturnValue({ call: async () => ({ records: [{ destination_amount: '5.0000000', path: [] }] }) })
})
afterEach(cleanup)

// Breaks: a second swap sells XLM the person already had.
it('does not offer the swap again when Stellar did not answer, and links it', async () => {
  horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
  await act(async () => { render(<BuyWithNairaPage />) })
  await screen.findByText('Swap sent, not confirmed yet')
  expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(horizon.submitTransaction.mock.calls[0][0].hash().toString('hex'))
  expect(screen.queryByRole('button', { name: 'Convert to USDC' })).toBeNull()
  expect(document.body.textContent).not.toContain('did not go through')
  expect(shouldAutoConvert(mockOrder.orderId)).toBe(false)
})

it('offers it again when Stellar refused it', async () => {
  horizon.submitTransaction.mockRejectedValue({ response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_under_dest_min'] } } } } })
  await act(async () => { render(<BuyWithNairaPage />) })
  await screen.findByRole('button', { name: 'Convert to USDC' })
  expect(screen.getByRole('alert').textContent).toMatch(/slippage/)
})
