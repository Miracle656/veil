import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

const mockCashOut = jest.fn()
const mockBuy = jest.fn()
let mockNetwork = 'mainnet'
jest.mock('../network', () => ({ ...jest.requireActual('../network'), getNetworkName: () => mockNetwork }))
jest.mock('../offramp', () => ({ getOrderStatus: (...asked: unknown[]) => mockCashOut(...asked) }))
jest.mock('../ngn', () => ({ getOnrampStatus: (...asked: unknown[]) => mockBuy(...asked) }))

import { rememberPaid, settlePaid } from '../depositsPaid'
import { askAboutNairaOrders, isAsked, keepNairaOrder, nairaOrders, noteCashOutPaid, shortly, wentIn, type NairaOrder } from '../nairaOrders'
import { BILL_ORDERS_KEY, BUY_ORDER_KEY, NAIRA_ORDERS_KEY, clearActiveNetworkWallet, walletLocal } from '../walletStorage'

const DAY = 86_400_000
const HASH = 'ab'.repeat(32)
const now = Date.now()
const cashOut = (more: Partial<NairaOrder> = {}) => keepNairaOrder({ kind: 'cashout', account: 'GME', orderId: 'c1', amountNGN: 30_000, amountCrypto: 20, asset: 'usdc', status: 'initiated', time: now, until: now + 600_000, address: 'GORDER', readToken: 'read-1', ...more })
const buy = (more: Partial<NairaOrder> = {}) => keepNairaOrder({ kind: 'buy', account: 'GME', orderId: 'b1', customerRef: 'customer-1', amountNGN: 5_000, amountCrypto: 24, asset: 'xlm', status: 'initiated', time: now - 1, until: now + 600_000, ...more })
const one = () => nairaOrders('GME')[0]

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
})

it('keeps what a receipt needs and nothing else, for the account that made it', () => {
  cashOut({ bankName: 'Some Bank', accountName: 'Some Name', bankAccount: '0123456789' } as Partial<NairaOrder>)
  expect(localStorage.getItem(NAIRA_ORDERS_KEY)).not.toMatch(/Some Name|0123456789/)
  expect(one()).toMatchObject({ orderId: 'c1', bankName: 'Some Bank', readToken: 'read-1' })
  expect(nairaOrders('GOTHER')).toEqual([])
  expect(nairaOrders(null)).toEqual([])
})

it('an answer without a word or an amount leaves what is known', async () => {
  cashOut({ status: 'processing: in bank queue' })
  mockCashOut.mockResolvedValue({ status: '', amountNGN: 0 })
  await askAboutNairaOrders('GME')
  expect(one()).toMatchObject({ status: 'processing: in bank queue', amountNGN: 30_000, arrived: true })
  mockCashOut.mockRejectedValue(new Error('offline'))
  await askAboutNairaOrders('GME')
  expect(one().status).toBe('processing: in bank queue')
})

it('asks about a paid cash-out until the naira are there or the USDC is back, and then lets its token go', async () => {
  cashOut({ txHash: HASH })
  for (const word of ['disbursed', 'failed: account not found', 'refund_pending', 'refunded (failed)']) {
    mockCashOut.mockResolvedValue({ status: word, amountNGN: 29_990, amountStableCoin: 20 })
    await askAboutNairaOrders('GME')
    expect(one().status).toBe(word)
  }
  expect(mockCashOut).toHaveBeenCalledTimes(4)
  expect(mockCashOut).toHaveBeenLastCalledWith('c1', 'read-1')
  await askAboutNairaOrders('GME')
  expect(mockCashOut).toHaveBeenCalledTimes(4)
  expect(localStorage.getItem(NAIRA_ORDERS_KEY)).not.toContain('read-1')
  expect(one().amountNGN).toBe(29_990)
})

it('knows the payment that Send made for it, also when its page was not opened again', async () => {
  cashOut()
  rememberPaid({ network: 'mainnet', address: 'GORDER', asset: 'USDC', amount: 200_000_000n, hash: HASH, until: Math.floor(now / 1000) + 60 })
  settlePaid(HASH, 'landed')
  mockCashOut.mockResolvedValue({ status: 'initiated' })
  await askAboutNairaOrders('GME')
  expect(wentIn(one())).toBe(true)
})

it('a payment to the address of a cash-out is written to that order, and to no other', () => {
  cashOut()
  cashOut({ orderId: 'c0', address: 'GELSE' })
  noteCashOutPaid('GNOBODY', HASH)
  expect(nairaOrders('GME').some(wentIn)).toBe(false)
  mockNetwork = 'testnet'
  noteCashOutPaid('GORDER', HASH)
  mockNetwork = 'mainnet'
  expect(nairaOrders('GME').some(wentIn)).toBe(false)
  noteCashOutPaid('GORDER', HASH)
  expect(nairaOrders('GME').filter(wentIn)).toMatchObject([{ orderId: 'c1', txHash: HASH }])
  // The first payment is the one that paid it.
  noteCashOutPaid('GORDER', 'cd'.repeat(32))
  expect(nairaOrders('GME').filter(wentIn)).toMatchObject([{ orderId: 'c1', txHash: HASH }])
  // One that fails after that has the money in it, and is asked about for two weeks.
  expect(isAsked({ ...nairaOrders('GME').find(wentIn)!, status: 'failed: account not found', time: now - 13 * DAY })).toBe(true)
})

it('one whose time is over reads "Expired" while nobody has seen a payment, and is asked about for two days', async () => {
  buy({ until: now - 1 })
  expect(shortly(one())).toEqual({ label: 'Expired', tone: 'failed' })
  expect(isAsked(one())).toBe(true)
  expect(isAsked({ ...one(), time: now - 3 * DAY })).toBe(false)
  mockBuy.mockResolvedValue({ status: 'processing' })
  await askAboutNairaOrders('GME')
  expect(mockBuy).toHaveBeenCalledWith('customer-1', 'b1')
  expect(shortly(one()).label).toBe('Pending')
  expect(isAsked({ ...one(), time: now - 3 * DAY })).toBe(true)
  // A paid one is never called expired by the clock.
  cashOut({ until: now - 1, txHash: HASH })
  expect(shortly(one()).label).toBe('Pending')
})

it.each([
  ['disbursed', true, 13, true],
  ['disbursed', true, 15, false],
  ['failed', true, 13, true],
  ['failed', false, 1, true],
  ['failed', false, 3, false],
  ['refund_pending', true, 90, true],
  ['settled', true, 0, false],
  ['refunded', true, 0, false],
])('a cash-out at "%s", paid %s, after %s days is asked about: %s', (status, paid, days, asked) => {
  cashOut({ status, ...(paid && { txHash: HASH }), time: now - days * DAY, until: now - days * DAY + 600_000 })
  expect(isAsked(one())).toBe(asked)
})

it('goes when the wallet it belongs to is removed from this browser', () => {
  cashOut()
  const others = [BILL_ORDERS_KEY, BUY_ORDER_KEY]
  for (const key of others) walletLocal.setItem(key, '[]')
  const kept = () => others.map((key) => walletLocal.getItem(key))
  mockNetwork = 'testnet'
  clearActiveNetworkWallet()
  mockNetwork = 'mainnet'
  expect(nairaOrders('GME')).toHaveLength(1)
  expect(kept()).toEqual(['[]', '[]'])
  clearActiveNetworkWallet()
  expect(nairaOrders('GME')).toEqual([])
  expect(kept()).toEqual([null, null])
})

it('is nothing when what is stored cannot be read', () => {
  for (const text of ['{{{', '{}', '[null, {"kind":"cashout"}]']) {
    localStorage.setItem(NAIRA_ORDERS_KEY, text)
    expect(nairaOrders('GME')).toEqual([])
  }
})
