/** Buying with naira: the account to pay is there while the order waits and has time left, and the order stays in sight until its end is known. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
let mockAccount: string | null = 'GME'
jest.mock('../../lib/feePayer', () => ({ ensureFeePayer: async () => mockAccount && { publicKey: () => mockAccount }, peekFeePayerAddress: () => mockAccount }))
const mockStatus = jest.fn()
jest.mock('../../lib/ngn', () => ({
  ...jest.requireActual('../../lib/ngn'),
  isNairaNetwork: () => true,
  isNairaVerified: () => true,
  getCustomerRef: () => 'customer-1',
  getOnrampRate: async () => 1_000,
  getOnrampStatus: () => mockStatus(),
}))

import BuyWithNairaPage from '../../app/buy-ngn/page'
import { approveAutoConvert } from '../../lib/nairaAutoConvert'
import { rememberBuyWant } from '../../lib/nairaBuy'
import { nairaOrders } from '../../lib/nairaOrders'
import { loadOnrampOrder, rememberOnrampOrder, setNairaKycMismatch } from '../../lib/ngn'

const ACCOUNT = '0123456789'
const order = (leftMs: number) => ({ orderId: 'order-1', customerRef: 'customer-1', amountStableCoin: 24, amountNgn: 5_000, fee: 0, accountNumber: ACCOUNT, bankName: 'Some Bank', accountName: 'Some Name', status: 'initiated', expiresAt: new Date(Date.now() + leftMs).toISOString() })
const text = () => document.body.textContent!
const open = async (status: string, leftMs = 600_000) => {
  cleanup()
  mockStatus.mockResolvedValue({ status })
  rememberOnrampOrder(order(leftMs))
  await act(async () => { render(<BuyWithNairaPage />) })
  await act(async () => {})
}
const asksForMoney = () => /Send exactly|Transfer from your bank/.test(text())

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  mockAccount = 'GME'
  rememberBuyWant('xlm')
})
afterEach(cleanup)

it('shows the account while the order waits and has time left', async () => {
  await open('pending')
  expect(text()).toContain(ACCOUNT)
  expect(asksForMoney()).toBe(true)
})

it.each([
  ['processing', 'The order is under way.'],
  ['settlement_pending', 'The order is under way.'],
  ['refund_pending', 'Your naira are being sent back.'],
  ['cancel_requested', 'The order is being cancelled. Do not send anything to its account any more.'],
  ['failed', 'If you sent the transfer, Veil does not know yet what became of it, and keeps asking.'],
  ['a word nobody knows', 'Veil does not understand how this order stands'],
])('"%s" is told as it stands, and asks for no money', async (word, said) => {
  for (const left of [600_000, -60_000]) {
    await open(word, left)
    expect(text()).toContain(said)
    expect(text()).not.toMatch(/naira has arrived|naira landed|seen no transfer|did not go through|went back|on its way to you/i)
    expect(asksForMoney()).toBe(false)
    expect(loadOnrampOrder()?.orderId).toBe('order-1')
  }
})

it.each(['refund completed', 'refunded (failed)'])('"%s" went back, and is no delivery', async (word) => {
  await open(word)
  expect(text()).toContain('Your naira went back')
  expect(text()).not.toMatch(/Sent to you|on its way/)
  expect(asksForMoney()).toBe(false)
})

it('says after the time that no transfer was seen so far, goes on asking, and finds one that comes late', async () => {
  jest.useFakeTimers({ advanceTimers: true })
  try {
    await open('pending', -60_000)
    expect(text()).toContain('The time is over')
    expect(text()).toContain('Veil has seen no transfer for this order.')
    expect(text()).toContain(`Do not send money to ${ACCOUNT}, Some Bank, any more.`)
    expect(asksForMoney()).toBe(false)
    expect(screen.queryByPlaceholderText('₦ amount')).toBeNull()
    mockStatus.mockResolvedValue({ status: 'processing' })
    await act(async () => { await jest.advanceTimersByTimeAsync(11_000) })
    expect(text()).toContain('The order is under way.')
  } finally {
    jest.useRealTimers()
  }
})

it('says "sent" when the order says so, and not that the crypto arrived', async () => {
  await open('completed')
  expect(text()).toContain('Sent to you')
  expect(text()).toContain('The order says that your 24 XLM is sent.')
  expect(text()).not.toMatch(/naira landed|has arrived/)
})

it('another order can be started once this one asks for no money', async () => {
  await open('refund_pending')
  fireEvent.click(screen.getByRole('button', { name: 'Start a new order' }))
  expect(screen.getByPlaceholderText('₦ amount')).toBeTruthy()
  expect(loadOnrampOrder()).toBeNull()
})

it.each([['pending', -60_000], ['processing', 600_000]])('an order at "%s" that is in no list yet is written down, and stays there when a new one is started', async (status, leftMs) => {
  await open(status, leftMs)
  const kept = { orderId: 'order-1', customerRef: 'customer-1', amountNGN: 5_000, amountCrypto: 24, asset: 'xlm', status }
  expect(nairaOrders('GME')).toMatchObject([kept])
  expect(nairaOrders('GME')[0].time).toBeLessThanOrEqual(nairaOrders('GME')[0].until)
  fireEvent.click(screen.getByRole('button', { name: 'Start a new order' }))
  expect(loadOnrampOrder()).toBeNull()
  expect(nairaOrders('GME')).toMatchObject([kept])
})

it('says that Activity shows it, and offers a new one, only once it is written down', async () => {
  mockAccount = null
  await open('processing')
  expect(text()).toContain('The order is under way.')
  expect(text()).not.toContain('Activity shows how it stands')
  expect(screen.queryByRole('button', { name: 'Start a new order' })).toBeNull()
})

it('says where the USDC comes from, for somebody who chose USDC', async () => {
  rememberBuyWant('usdc')
  approveAutoConvert('order-1')
  for (const status of ['pending', 'processing']) {
    await open(status)
    expect(text()).toContain('Come back to this page when the XLM is there: Veil swaps it to USDC here.')
  }
  expect(text()).toContain('If you start a new order, the XLM of this one stays XLM. You can swap it on Swap.')
  await open('refunded (failed)')
  expect(text()).not.toMatch(/Come back to this page|stays XLM/)
  rememberBuyWant('xlm')
  await open('processing')
  expect(text()).not.toMatch(/Come back to this page|stays XLM/)
})

it('does not say that Veil swaps it when nobody approved that', async () => {
  rememberBuyWant('usdc')
  await open('processing')
  expect(text()).toContain('Come back to this page when the XLM is there: you can swap it to USDC from here.')
})

it('an identity check that does not match leads to Veil’s support, with the reference and nothing else', async () => {
  setNairaKycMismatch(true)
  await open('pending')
  expect(text()).toContain('support@useveilapp.xyz')
  const mail = new URL(screen.getByRole('link', { name: 'Write to support' }).getAttribute('href')!)
  expect(mail.protocol + mail.pathname).toBe('mailto:support@useveilapp.xyz')
  expect(mail.searchParams.get('subject')).toBe('Veil, reference customer-1')
  expect(mail.searchParams.get('body')).toBe('Reference: customer-1\n\nWhat happened:\n')
})
