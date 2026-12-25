/** Cash out: an order is paid on another page, so it is kept, opened again with its status, and paid once. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

const mockPush = jest.fn()
jest.mock('next/navigation', () => {
  const router = { push: (to: string) => mockPush(to), replace: jest.fn() }
  return { useRouter: () => router }
})
const mockStatus = jest.fn()
jest.mock('../../lib/offramp', () => ({
  ...jest.requireActual('../../lib/offramp'),
  isOfframpAvailable: async () => true,
  getOfframpRate: async () => ({ rate: 1_500, coin: 'usdc', indicative: true }),
  getOrderStatus: (...asked: unknown[]) => mockStatus(...asked),
}))
let mockMainnet = true
jest.mock('../../lib/ngn', () => ({ ...jest.requireActual('../../lib/ngn'), isNairaNetwork: () => mockMainnet }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))

import CashOutPage from '../../app/cashout/page'
import { depositsPaidIn, depositsPaidText, rememberPaid, settlePaid } from '../../lib/depositsPaid'
import { getNetworkName } from '../../lib/network'
import { activeOrder, isFailure, isTerminal, rememberActiveOrder } from '../../lib/offramp'
import { walletSession } from '../../lib/walletStorage'

const me = Keypair.random()
const address = Keypair.random().publicKey()
const HASH = 'ab'.repeat(32)
const order = { id: 'order-1', walletAddress: address, coinType: '', chain: 'stellar', coin: 'usdc', amountStableCoin: 20, amountNGN: 30_000, rate: 1_500, status: 'initiated', accessToken: 'read-1' }
const says = (status: string) => mockStatus.mockResolvedValue({ id: 'order-1', status, amountStableCoin: 20, amountNGN: 30_000 })
const open = async () => {
  cleanup()
  await act(async () => { render(<CashOutPage />) })
  await act(async () => {})
}
const text = () => document.body.textContent!
const pay = () => screen.queryByRole('button', { name: 'Pay from wallet' })

beforeEach(() => {
  jest.clearAllMocks()
  mockMainnet = true
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', me.secret())
  // Nothing of Stellar answers here.
  globalThis.fetch = jest.fn(async () => { throw new Error('offline') }) as unknown as typeof fetch
  rememberActiveOrder({ account: me.publicKey(), order, createdAt: Date.now() - 60_000 })
  says('initiated')
})

it('opens the order again with its address, its clock and its status', async () => {
  await open()
  expect(text()).toContain(address)
  expect(text()).toContain('Waiting for your USDC')
  expect(text()).toMatch(/[89]:\d\d left to send/)
  expect(pay()).not.toBeNull()
  // With what the server gave for reading it, and once, not over and over.
  expect(mockStatus.mock.calls).toEqual([['order-1', 'read-1']])
  fireEvent.click(pay()!)
  expect(mockPush.mock.calls[0][0]).toContain(`/send?to=${address}&amount=20&asset=USDC`)
})

it('is paid once: not again while its payment is in doubt, nor after it went through', async () => {
  rememberPaid({ network: getNetworkName(), address, asset: 'USDC', amount: 200_000_000n, hash: HASH, until: Math.floor(Date.now() / 1000) + 60 })
  await open()
  expect(text()).toContain('nobody has confirmed it yet. Do not pay again')
  expect(pay()).toBeNull()
  expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(HASH)

  await act(async () => settlePaid(HASH, 'landed'))
  expect(text()).toContain('It is paid.')
  expect(pay()).toBeNull()

  // The order keeps its payment, also when Send has let go of it.
  localStorage.removeItem('veil_deposits_paid')
  expect(depositsPaidIn(depositsPaidText())).toEqual([])
  await open()
  expect(text()).toContain('It is paid.')
  expect(pay()).toBeNull()
})

it('can be paid again when the network says that its payment never went through', async () => {
  rememberPaid({ network: getNetworkName(), address, asset: 'USDC', amount: 200_000_000n, hash: HASH, until: 1 })
  settlePaid(HASH, 'gone')
  await open()
  expect(pay()).not.toBeNull()
})

it('ends with what became of it, and a new one can be started', async () => {
  says('settled')
  await open()
  expect(text()).toContain('Paid out')
  expect(activeOrder(me.publicKey())).toBeNull()

  rememberActiveOrder({ account: me.publicKey(), order, createdAt: Date.now() })
  says('refunded (failed)')
  await open()
  expect(text()).toContain('Refunded to your wallet')
  expect(pay()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Start a new cash out' }))
  expect(screen.getByLabelText('Amount in naira')).toBeTruthy()
})

it('a paid one goes on by itself, and another can be started meanwhile', async () => {
  rememberActiveOrder({ account: me.publicKey(), order, createdAt: Date.now() - 3_600_000, payHash: HASH })
  mockStatus.mockRejectedValue(new Error('Order not found'))
  await open()
  expect(text()).toContain('It is paid.')
  fireEvent.click(screen.getByRole('button', { name: 'Start another cash out' }))
  expect(screen.getByLabelText('Amount in naira')).toBeTruthy()
  expect(activeOrder(me.publicKey())).toBeNull()
})

it('is opened for the account that made it, and for no other', async () => {
  walletSession.setItem('veil_signer_secret', Keypair.random().secret())
  await open()
  expect(text()).not.toContain(address)
  expect(screen.getByLabelText('Amount in naira')).toBeTruthy()
})

describe('on the test network', () => {
  beforeEach(() => { mockMainnet = false })

  it('says that it takes mainnet, and offers no amount', async () => {
    localStorage.clear()
    await open()
    expect(text()).toContain('Switch to mainnet to cash out')
    expect(text()).not.toMatch(/₦|available/)
    expect(screen.queryByLabelText('Amount in naira')).toBeNull()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('still shows an open order with its status, and does not pay it from here', async () => {
    await open()
    expect(text()).toContain('Waiting for your USDC')
    expect(text()).toContain('Switch to mainnet in Settings to pay it')
    expect(pay()).toBeNull()
    expect(text()).not.toContain(address)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the order' }))
    expect(text()).toContain('Switch to mainnet to cash out')
  })
})

it('knows every word an order ends with', () => {
  for (const status of ['settled', 'disbursed']) expect([isTerminal(status), isFailure(status)]).toEqual([true, false])
  for (const status of ['expired (timeout)', 'refunded (failed)', 'cancelled', 'reversed', 'rejected', 'failed: account not found']) expect([isTerminal(status), isFailure(status)]).toEqual([true, true])
  // One of these beside it means that it has not ended yet.
  for (const status of ['initiated', 'awaiting_deposit', 'bank queue', 'refund_pending', 'cancel_requested', 'refund processing']) expect([isTerminal(status), isFailure(status)]).toEqual([false, false])
})
