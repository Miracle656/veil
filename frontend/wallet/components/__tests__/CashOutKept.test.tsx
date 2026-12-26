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
import { keepNairaOrder, nairaOrders } from '../../lib/nairaOrders'
import { activeOrder, rememberActiveOrder } from '../../lib/offramp'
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
  expect(text()).toContain('It is paid out')
  expect(text()).toContain('The naira are in the account.')
  expect(activeOrder(me.publicKey())).toBeNull()

  rememberActiveOrder({ account: me.publicKey(), order, createdAt: Date.now() })
  says('refunded (failed)')
  await open()
  expect(text()).toContain('It came back')
  expect(text()).toContain('Your USDC was sent back to your spending account.')
  expect(pay()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Start a new cash out' }))
  expect(screen.getByLabelText('Amount in naira')).toBeTruthy()
})

describe('what is said about the money', () => {
  it('remembers that the USDC came in, also when the service names it no more', async () => {
    says('processing: in bank queue')
    await open()
    says('failed')
    await open()
    expect(text()).toContain('Your USDC was sent. Veil does not know yet what became of it, and keeps asking.')
    expect(nairaOrders(me.publicKey())).toMatchObject([{ arrived: true, status: 'failed' }])
    expect(activeOrder(me.publicKey())).not.toBeNull()
  })

  const offersToPay = () => pay() !== null || screen.queryByRole('button', { name: /Copy/ }) !== null || text().includes(address) || text().includes('Send exactly')

  it.each(['disbursed', 'completed', 'Settled in treasury'])('"%s" says that the bank was told to pay, not that it is paid out, and is asked about on', async (word) => {
    says(word)
    await open()
    expect(text()).toContain('The bank was told to pay. Veil does not know yet that the naira are in the account.')
    expect(text()).not.toMatch(/paid out|naira are in the account\.$|Naira sent/i)
    expect(offersToPay()).toBe(false)
    expect(activeOrder(me.publicKey())?.order.id).toBe('order-1')
  })

  it.each([
    ['refund_pending', 'Your USDC is being sent back.'],
    ['awaiting_refund', 'Your USDC is being sent back.'],
    ['cancel_requested', 'The order is being cancelled. Do not pay it any more.'],
    ['processing: in bank queue', 'Your USDC is there. The naira go to the bank now.'],
    ['a word nobody knows', 'Veil does not understand how this order stands, so it offers no payment.'],
  ])('"%s" is told as begun, or not at all, and no payment is offered', async (word, said) => {
    says(word)
    await open()
    expect(text()).toContain(said)
    expect(text()).not.toMatch(/It came back|was sent back|Refunded|was cancelled|paid out/)
    expect(offersToPay()).toBe(false)
    expect(activeOrder(me.publicKey())).not.toBeNull()
  })

  it('offers no payment after the ten minutes, promises no refund, and goes on asking', async () => {
    rememberActiveOrder({ account: me.publicKey(), order, createdAt: Date.now() - 601_000 })
    await open()
    expect(text()).toContain('The ten minutes are over')
    expect(text()).toContain('Do not send USDC to its address any more.')
    expect(text()).not.toMatch(/refund/i)
    expect(offersToPay()).toBe(false)
    expect(activeOrder(me.publicKey())).not.toBeNull()
  })

  it('a paid order that failed is not over until it is known where the USDC went', async () => {
    rememberActiveOrder({ account: me.publicKey(), order, createdAt: Date.now() - 60_000, payHash: HASH })
    says('failed: account not found')
    await open()
    expect(text()).toContain('The payout failed')
    expect(text()).toContain('Veil does not know yet what became of it, and keeps asking.')
    expect(activeOrder(me.publicKey())?.payHash).toBe(HASH)
    expect(offersToPay()).toBe(false)
  })

  it('knows the payment that Send wrote to the order, also when Send has let go of it', async () => {
    keepNairaOrder({ kind: 'cashout', account: me.publicKey(), orderId: 'order-1', time: Date.now() - 60_000, until: Date.now() + 540_000, address, txHash: HASH })
    says('failed: account not found')
    await open()
    expect(text()).toContain('Veil does not know yet what became of it, and keeps asking.')
    expect(text()).not.toContain('from another wallet')
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(HASH)
    expect(activeOrder(me.publicKey())).not.toBeNull()
  })

  it('one that came to an end unpaid says that no naira were paid, and promises nothing', async () => {
    says('expired (timeout)')
    await open()
    expect(text()).toContain('No USDC came in time, so no naira were paid.')
    expect(text()).not.toMatch(/refund|sent back/i)
    expect(offersToPay()).toBe(false)
  })

  it('offers no payment until the service has said how an earlier order stands', async () => {
    mockStatus.mockReturnValue(new Promise(() => {}))
    await open()
    expect(text()).toContain('Asking how it stands')
    expect(offersToPay()).toBe(false)
    expect(screen.queryByLabelText('Amount in naira')).toBeNull()
  })

  it('takes the clock of one that was made at an earlier try from the service', async () => {
    rememberActiveOrder({ account: me.publicKey(), order: { ...order, replayed: true }, createdAt: Date.now() })
    mockStatus.mockResolvedValue({ id: 'order-1', status: 'initiated', amountStableCoin: 20, amountNGN: 30_000, createdAt: new Date(Date.now() - 480_000).toISOString() })
    await open()
    expect(text()).toMatch(/[12]:\d\d left to send/)
  })
})

it('a paid one goes on by itself, and another can be started meanwhile', async () => {
  rememberActiveOrder({ account: me.publicKey(), order, createdAt: Date.now() - 3_600_000, payHash: HASH })
  mockStatus.mockRejectedValue(new Error('Order not found'))
  await open()
  expect(text()).toContain('It is paid.')
  fireEvent.click(screen.getByRole('button', { name: 'Start another cash out' }))
  expect(screen.getByLabelText('Amount in naira')).toBeTruthy()
  expect(activeOrder(me.publicKey())).toBeNull()
  // The first one stays in sight, and is asked about, also when the page is opened again.
  expect(nairaOrders(me.publicKey())).toMatchObject([{ orderId: 'order-1', txHash: HASH, readToken: 'read-1' }])
  says('disbursed')
  await open()
  expect(text()).toContain('Under way')
  expect(text()).toContain('Sent to the bank')
  expect(mockStatus).toHaveBeenLastCalledWith('order-1', 'read-1')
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
