/** Activity: what was cashed out and bought in naira, each as it stands. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

const me = Keypair.random().publicKey()
const mockMe = me
const mockShop = Keypair.random().publicKey()
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
let mockMainnet = true
const mockBuy = jest.fn()
jest.mock('../../lib/ngn', () => ({ ...jest.requireActual('../../lib/ngn'), isNairaNetwork: () => mockMainnet, getOnrampStatus: () => mockBuy(), getBillStatus: async () => ({ status: 'refund_pending' }) }))
const mockCashOut = jest.fn()
jest.mock('../../lib/offramp', () => ({ ...jest.requireActual('../../lib/offramp'), getOrderStatus: () => mockCashOut() }))
jest.mock('../../lib/feePayer', () => ({ peekFeePayerAddress: () => mockMe }))
jest.mock('../../hooks/useSessionWallet', () => ({ useSessionWallet: () => 'C' + 'A'.repeat(55) }))
jest.mock('../../hooks/useReverseName', () => ({ useReverseName: () => ({ name: null }) }))
jest.mock('../../lib/homeRefresh', () => ({ refreshActivity: async () => {} }))
jest.mock('../../lib/activityFeed', () => ({
  LIVE_PAUSE_MS: 1, onLiveActivity: () => () => {}, openActivityFeed: () => {},
  useActivityFeed: () => [{ id: '1', type: 'sent', amount: '20', asset: 'USDC', counterparty: mockShop, timestamp: 1, hash: 'ab'.repeat(32) }],
}))

import ActivityPage from '../../app/activity/page'
import { saveBillOrder } from '../../lib/billOrders'
import { keepNairaOrder } from '../../lib/nairaOrders'
import { rememberDepositAddress } from '../../lib/offramp'

const now = Date.now()
const text = () => document.body.textContent!
const chip = () => screen.queryByRole('button', { name: 'In naira' })
const open = async () => {
  await act(async () => { render(<ActivityPage />) })
  await act(async () => {})
}

beforeEach(() => {
  mockMainnet = true
  localStorage.clear()
  keepNairaOrder({ kind: 'cashout', account: me, orderId: 'c1', amountNGN: 30_000, amountCrypto: 20, asset: 'usdc', status: 'initiated', time: now, until: now + 600_000, bankName: 'Some Bank', txHash: 'ab'.repeat(32), readToken: 'read-1' })
  keepNairaOrder({ kind: 'buy', account: me, orderId: 'b1', customerRef: 'customer-1', amountNGN: 5_000, amountCrypto: 24, asset: 'xlm', status: 'initiated', time: now - 1, until: now + 600_000 })
  saveBillOrder({ orderId: 'a1', customerRef: 'customer-1', category: 'airtime', provider: 'MTN', identifier: '08035124471', amount: 1_000, asset: 'xlm', status: 'processing', time: now + 1, txHash: 'cd'.repeat(32) })
  mockCashOut.mockResolvedValue({ status: 'disbursed', amountNGN: 30_000, amountStableCoin: 20 })
  mockBuy.mockResolvedValue({ status: 'completed' })
})
afterEach(cleanup)

it('asks about each when it opens, and says no more than the service said', async () => {
  await open()
  fireEvent.click(chip()!)
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    expect.stringMatching(/^Airtime.*₦1,000Being sent back/),
    expect.stringMatching(/^Cash outSome Bank.*₦30,000Sent to the bankOrder amount20 USDC/),
    expect.stringMatching(/^Buy with naira.*₦5,000CompletedSent to you24 XLM/),
  ])
  expect(text()).not.toMatch(/Paid out|You received/)
})

it('calls the payment of a cash-out what it was', async () => {
  rememberDepositAddress(mockShop)
  await open()
  expect(text()).toContain('Sent to cash out')
})

it('is not there on the test network, nor without an order', async () => {
  mockMainnet = false
  await open()
  expect(chip()).toBeNull()
  cleanup()
  mockMainnet = true
  localStorage.clear()
  await open()
  expect(chip()).toBeNull()
})
