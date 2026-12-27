/** Sending money into a liquidity pool and out of it (lib/pools/send.ts), with stand-ins for Horizon and the passkey. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Account, Keypair, NetworkError, type Operation, type Transaction } from '@stellar/stellar-sdk'

const mockHorizon = { loadAccount: jest.fn(), submitTransaction: jest.fn(), fetchTimebounds: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const real = jest.requireActual('@stellar/stellar-sdk')
  return { ...real, Horizon: { ...real.Horizon, Server: class { loadAccount = mockHorizon.loadAccount; submitTransaction = mockHorizon.submitTransaction; fetchTimebounds = mockHorizon.fetchTimebounds } } }
})
jest.mock('../network', () => {
  const real = jest.requireActual('../network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
const mockPasskey = jest.fn()
jest.mock('../passkeyAuth', () => ({ requirePasskey: () => mockPasskey() }))
const mockPayer = Keypair.random()
jest.mock('../passkeySigner', () => ({ getFeePayerKeypair: () => mockPayer }))
const mockPrices = jest.fn()
jest.mock('../fetchPrice', () => ({ fetchPrice: async (code: string) => mockPrices()[code] ?? null }))

import { USDC_MAINNET_ISSUER } from '../assets'
import { NETWORKS } from '../network'
import { EMPTY_ACCOUNT, readPoolAccount } from '../pools/account'
import { pairFor } from '../pools/amounts'
import { poolIdOf, poolOf } from '../pools/list'
import { putIntoPool, takeOutOfPool } from '../pools/send'
import { keepSentPoolTx, sentPoolTx } from '../pools/unconfirmed'
import { UnconfirmedTransactionError } from '../txUnconfirmed'

const ONE = 10_000_000n
const id = poolIdOf({ code: 'XLM', issuer: null }, { code: 'USDC', issuer: USDC_MAINNET_ISSUER })
const record = (usdc = '1000.0000000') => ({
  id, fee_bp: 30, total_shares: '3000.0000000', reserves: [{ asset: 'native', amount: '9000.0000000' }, { asset: `USDC:${USDC_MAINNET_ISSUER}`, amount: usdc }],
})
const shown = poolOf(record(), 'mainnet')!
const most = pairFor(shown, 'a', 9n * ONE)
const me = mockPayer.publicKey()
let pool: () => { status: number; body?: unknown }

function holding(over: { xlm?: string; usdc?: string; shares?: string } = {}) {
  mockHorizon.loadAccount.mockImplementation(async () =>
    Object.assign(new Account(me, '5'), {
      subentry_count: over.shares ? 3 : 1,
      balances: [
        { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_MAINNET_ISSUER, balance: over.usdc ?? '50.0000000' },
        ...(over.shares ? [{ asset_type: 'liquidity_pool_shares', liquidity_pool_id: id, balance: over.shares }] : []),
        { asset_type: 'native', balance: over.xlm ?? '100.0000000' },
      ],
    }),
  )
}
const sentTx = () => mockHorizon.submitTransaction.mock.calls[0][0] as Transaction

beforeEach(() => {
  jest.resetAllMocks()
  localStorage.clear()
  holding()
  pool = () => ({ status: 200, body: record() })
  mockPrices.mockReturnValue({ XLM: 1 / 9, USDC: 1 })
  mockHorizon.submitTransaction.mockResolvedValue({})
  mockHorizon.fetchTimebounds.mockImplementation(async (seconds: number) => ({ minTime: 0, maxTime: Math.floor(Date.now() / 1000) + seconds }))
  globalThis.fetch = jest.fn(async () => {
    const { status, body } = pool()
    return { status, ok: status === 200, json: async () => body }
  }) as unknown as typeof fetch
})

it('puts in after one approval, and keeps nothing once the network took it', async () => {
  const hash = await putIntoPool(shown, most)
  expect(mockPasskey).toHaveBeenCalledTimes(1)
  expect(sentTx().hash().toString('hex')).toBe(hash)
  expect(sentTx().operations.map((op) => op.type)).toEqual(['changeTrust', 'liquidityPoolDeposit'])
  expect(sentPoolTx(me)).toBeNull()
})

it.each([
  ['a price away from the market', () => mockPrices.mockReturnValue({ XLM: 0.12, USDC: 1 }), /away from the market/],
  ['a market price that was not read', () => mockPrices.mockReturnValue({}), /could not be read/],
  ['too little USDC by now', () => holding({ usdc: '0.5000000' }), /Not enough USDC/],
  ['too little XLM to lock', () => holding({ xlm: '10.6000000' }), /Not enough XLM/],
  ['a pool that moved since it was shown', () => (pool = () => ({ status: 200, body: record('1010.0000000') })), /moved while you were looking/],
  ['a pool that does not answer', () => (pool = () => ({ status: 503 })), /could not be read/],
])('stops before the passkey for %s', async (_name, change, words) => {
  change()
  await expect(putIntoPool(shown, most)).rejects.toThrow(words)
  expect(mockPasskey).not.toHaveBeenCalled()
  expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()
})

it('takes out whatever the market price is, or when there is none', async () => {
  holding({ shares: '30.0000001' })
  mockPrices.mockReturnValue({})
  await takeOutOfPool(shown, 'all')
  expect(sentTx().operations[0] as Operation.LiquidityPoolWithdraw).toMatchObject({ type: 'liquidityPoolWithdraw', amount: '30.0000001' })
})

describe('the pool’s line, which locks 1 XLM', () => {
  const kinds = () => sentTx().operations.map((op) => op.type)
  const stays = 'The 1 XLM locked for this pool stays locked. It comes back the next time you take everything out.'
  it('is closed with the last of it, in the same transaction', async () => {
    holding({ shares: '30.0000001' })
    expect(await takeOutOfPool(shown, 'all')).toEqual({ hash: sentTx().hash().toString('hex'), stillLocked: null })
    expect(kinds()).toEqual(['liquidityPoolWithdraw', 'changeTrust'])
    expect(Number((sentTx().operations[1] as Operation.ChangeTrust).limit)).toBe(0)
  })
  it('is closed with a share so small that it gives back nothing of one token, and none of that is asked for', async () => {
    const steep = record('0.0001000')
    pool = () => ({ status: 200, body: steep })
    holding({ shares: '0.0003000' })
    await takeOutOfPool(poolOf(steep, 'mainnet')!, 'all')
    expect(kinds()).toEqual(['liquidityPoolWithdraw', 'changeTrust'])
    expect(sentTx().operations[0]).toMatchObject({ amount: '0.0003000', minAmountA: '0.0008955', minAmountB: '0.0000000' })
  })
  it('stays open for what a part leaves in', async () => {
    holding({ shares: '30.0000001' })
    expect((await takeOutOfPool(shown, 15n * ONE)).stillLocked).toBeNull()
    expect(kinds()).toEqual(['liquidityPoolWithdraw'])
  })
  it('stays open when there is no XLM for a second fee, and the money still comes out', async () => {
    // Three entries and the account itself keep 2.5 XLM.
    holding({ shares: '30.0000001', xlm: '2.5199999' })
    expect((await takeOutOfPool(shown, 'all')).stillLocked).toBe(stays)
    expect(kinds()).toEqual(['liquidityPoolWithdraw'])
    expect(sentTx().fee).toBe('100000')
  })
  it('stays open when the XLM for that fee went while the passkey was open, and says so', async () => {
    holding({ shares: '30.0000001' })
    mockPasskey.mockImplementation(async () => holding({ shares: '30.0000001', xlm: '2.5199999' }))
    expect((await takeOutOfPool(shown, 'all')).stillLocked).toBe(stays)
    expect(kinds()).toEqual(['liquidityPoolWithdraw'])
  })
  it('stays open when more shares came in while the passkey was open', async () => {
    holding({ shares: '30.0000001' })
    mockPasskey.mockImplementation(async () => holding({ shares: '31.0000000' }))
    expect((await takeOutOfPool(shown, 'all')).stillLocked).toBe(stays)
    expect(kinds()).toEqual(['liquidityPoolWithdraw'])
    expect((sentTx().operations[0] as Operation.LiquidityPoolWithdraw).amount).toBe('30.0000001')
  })
})

it('sends nothing when the passkey is cancelled', async () => {
  mockPasskey.mockRejectedValue(new Error('cancelled'))
  await expect(putIntoPool(shown, most)).rejects.toThrow('cancelled')
  expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()
  expect(sentPoolTx(me)).toBeNull()
})

it('says what the network said when it turned it down, and lets it go', async () => {
  mockHorizon.submitTransaction.mockRejectedValue(
    Object.assign(new Error('400'), { response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_success', 'op_bad_price'] } } } } }),
  )
  await expect(putIntoPool(shown, most)).rejects.toThrow(/price moved/)
  expect(sentPoolTx(me)).toBeNull()
})

it('keeps one with no answer, and sends nothing more until it is settled', async () => {
  holding({ shares: '30.0000000' })
  mockHorizon.submitTransaction.mockRejectedValue(Object.assign(new Error('504'), { response: { status: 504, data: {} } }))
  await expect(putIntoPool(shown, most)).rejects.toBeInstanceOf(UnconfirmedTransactionError)
  expect(sentPoolTx(me)).toMatchObject({ hash: sentTx().hash().toString('hex'), what: 'put-in', pool: 'XLM and USDC' })
  await expect(putIntoPool(shown, most)).rejects.toThrow(/not confirmed yet/)
  await expect(takeOutOfPool(shown, 'all')).rejects.toThrow(/not confirmed yet/)
  expect(mockPasskey).toHaveBeenCalledTimes(1)
  expect(mockHorizon.submitTransaction).toHaveBeenCalledTimes(1)
})

it.each([
  ['put in', () => putIntoPool(shown, most)],
  ['take out', () => takeOutOfPool(shown, 'all')],
])('sets the deadline by the network’s clock, not the device’s, to %s', async (_name, send) => {
  holding({ shares: '30.0000000' })
  const networkNow = Math.floor(Date.now() / 1000) + 3_600
  mockHorizon.fetchTimebounds.mockImplementation(async (seconds: number) => ({ minTime: 0, maxTime: networkNow + seconds }))
  await send()
  expect(Number(sentTx().timeBounds!.maxTime)).toBe(networkNow + 90)
})

it('sends nothing when another window sent one while the passkey was open', async () => {
  const other = { hash: 'ab'.repeat(32), validUntil: Math.floor(Date.now() / 1000) + 80, what: 'put-in' as const, pool: 'XLM and USDC' }
  mockPasskey.mockImplementation(async () => void keepSentPoolTx(me, other, 'mainnet'))
  await expect(putIntoPool(shown, most)).rejects.toThrow(/not confirmed yet/)
  expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()
  expect(sentPoolTx(me)).toEqual(other)
})

it('gives up on an account that does not answer, before the passkey or after it', async () => {
  const answers = mockHorizon.loadAccount.getMockImplementation()!
  jest.useFakeTimers()
  try {
    for (const answered of [0, 1]) {
      mockPasskey.mockClear()
      mockHorizon.loadAccount.mockReset().mockImplementation(() => new Promise(() => {}))
      if (answered) mockHorizon.loadAccount.mockImplementationOnce(answers)
      const said = putIntoPool(shown, most).then(() => 'sent', (err: Error) => err.message)
      await jest.advanceTimersByTimeAsync(20_000)
      expect(await Promise.race([said, Promise.resolve('still waiting')])).toMatch(/account could not be read just now, so nothing was sent/)
      expect(mockPasskey).toHaveBeenCalledTimes(answered)
    }
  } finally {
    jest.useRealTimers()
  }
  expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()
})

it('asks once more for an account that did not answer, and not for one that is not there', async () => {
  mockHorizon.loadAccount.mockRejectedValueOnce(new Error('offline'))
  expect((await readPoolAccount(me, NETWORKS.mainnet)).tokens).toEqual({ [`USDC:${USDC_MAINNET_ISSUER}`]: 50n * ONE })
  expect(mockHorizon.loadAccount).toHaveBeenCalledTimes(2)
  mockHorizon.loadAccount.mockReset().mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } }))
  expect(await readPoolAccount(me, NETWORKS.mainnet)).toEqual(EMPTY_ACCOUNT)
  expect(mockHorizon.loadAccount).toHaveBeenCalledTimes(1)
})

it('asks no second time for an account when Horizon says it is asked too often', async () => {
  mockHorizon.loadAccount.mockRejectedValue(new NetworkError('Too Many Requests', { status: 429, title: 'Rate Limit Exceeded' } as never))
  await expect(readPoolAccount(me, NETWORKS.mainnet)).rejects.toThrow()
  expect(mockHorizon.loadAccount).toHaveBeenCalledTimes(1)
})
