/**
 * @jest-environment node
 *
 * Reading Home again. The rule under test: no answer is not a zero, so a part
 * that could not be read keeps what was known, and Home is told.
 */

import type { TxRecord } from '../../components/TxDetailSheet'

const mockLoadAccount = jest.fn()
const mockOperations = jest.fn()
jest.mock('@stellar/stellar-sdk', () => ({
  ...jest.requireActual('@stellar/stellar-sdk'),
  Horizon: {
    Server: jest.fn(() => ({
      loadAccount: mockLoadAccount,
      operations: () => ({ forAccount: () => ({ limit: () => ({ order: () => ({ call: mockOperations }) }) }) }),
    })),
  },
}))

const mockContractXlm = jest.fn()
const mockContractAssets = jest.fn()
jest.mock('../contractAssets', () => ({
  ...jest.requireActual('../contractAssets'),
  readContractXlm: (...args: unknown[]) => mockContractXlm(...args),
  readContractAssetBalances: (...args: unknown[]) => mockContractAssets(...args),
}))

const mockLending = jest.fn()
jest.mock('../blend', () => ({ loadBlendPositions: (...args: unknown[]) => mockLending(...args) }))

const mockPrices = jest.fn()
jest.mock('../fetchPrice', () => ({ fetchPrices: (...args: unknown[]) => mockPrices(...args) }))

jest.mock('../wraithBase', () => ({ wraithReady: async () => {}, wraithBase: () => 'https://indexer.test' }))
jest.mock('@veil/events', () => ({ createActivityFeed: () => ({ start: () => {}, stop: () => {} }) }))

import { hydrateActivityFeed } from '../activityFeed'
import {
  QUOTE_KEPT_MS,
  lendingReads,
  refreshActivity,
  refreshBalances,
  refreshHome,
  refreshLending,
  refreshQuotes,
} from '../homeRefresh'
import { homeOf, updateHome } from '../homeSnapshot'
import { getNativeAssetContractId, getUsdcIssuer } from '../network'
import { BLEND_FIXED_V2, BLEND_FIXED_V21 } from '../yield/mainnet'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC } from '../yield/testnet'

const xlm = { code: 'XLM', issuer: null }
const holding = (balance: string) => ({
  balances: [{ asset_type: 'native', balance }],
  subentry_count: 0,
  num_sponsoring: 0,
  num_sponsored: 0,
})
const settled = () => new Promise((resolve) => setImmediate(resolve))

/** A promise and the function that answers it. */
function later<T>() {
  let answer!: (value: T) => void
  const promise = new Promise<T>((resolve) => { answer = resolve })
  return { promise, answer }
}

let visit = 0
/** A wallet of the test's own, opened the way Home opens one. */
function openWallet(): string {
  const wallet = `wallet-${++visit}`
  homeOf(wallet)
  hydrateActivityFeed([])
  return wallet
}

beforeEach(() => {
  jest.resetAllMocks()
  const sdk = jest.requireMock('@stellar/stellar-sdk')
  sdk.Horizon.Server.mockImplementation(() => ({
    loadAccount: mockLoadAccount,
    operations: () => ({ forAccount: () => ({ limit: () => ({ order: () => ({ call: mockOperations }) }) }) }),
  }))
  mockContractXlm.mockResolvedValue(1)
  mockContractAssets.mockResolvedValue([])
  mockLoadAccount.mockResolvedValue(holding('5.0000000'))
  mockLending.mockResolvedValue([])
  mockPrices.mockResolvedValue({})
  mockOperations.mockResolvedValue({ records: [] })
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ transfers: [] }) })) as unknown as typeof fetch
})

afterEach(() => jest.restoreAllMocks())

describe('balances', () => {
  it('keeps what it knew when the network gives no answer, and says so', async () => {
    const wallet = openWallet()
    expect(await refreshBalances(wallet, 'spending-1')).toBe(true)
    const before = homeOf(wallet)
    expect(before).toMatchObject({ contractXlm: 1, spendingXlm: 5 })

    mockContractXlm.mockResolvedValue(null)
    mockLoadAccount.mockRejectedValue(new Error('network'))
    mockContractAssets.mockRejectedValue(new Error('network'))
    expect(await refreshBalances(wallet, 'spending-1')).toBe(false)
    expect(homeOf(wallet)).toMatchObject({ contractXlm: 1, spendingXlm: 5, balancesAt: before.balancesAt })
  })

  it('takes "no such account" as an answer: nobody has paid into it, so it holds nothing', async () => {
    const wallet = openWallet()
    mockLoadAccount.mockRejectedValue({ response: { status: 404 } })
    expect(await refreshBalances(wallet, 'spending-1')).toBe(true)
    expect(homeOf(wallet).spendingXlm).toBe(0)
  })

  it('does not put an old, slow answer over a newer one', async () => {
    const wallet = openWallet()
    const slow = later<unknown>()
    mockLoadAccount.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(holding('7.0000000'))

    const first = refreshBalances(wallet, 'spending-1')
    await refreshBalances(wallet, 'spending-1')
    slow.answer(holding('3.0000000'))
    await first

    expect(homeOf(wallet).spendingXlm).toBe(7)
  })

  it('reads the account it knew last when this visit does not know it', async () => {
    const wallet = openWallet()
    await refreshBalances(wallet, 'spending-1')
    mockLoadAccount.mockResolvedValue(holding('6.0000000'))
    expect(await refreshBalances(wallet, null)).toBe(true)
    expect(mockLoadAccount).toHaveBeenLastCalledWith('spending-1')
    expect(homeOf(wallet)).toMatchObject({ spending: 'spending-1', spendingXlm: 6 })
  })

  it('does not take an account it knows nothing of for an empty one', async () => {
    const wallet = openWallet()
    expect(await refreshBalances(wallet, null)).toBe(false)
    expect(mockLoadAccount).not.toHaveBeenCalled()
    expect(homeOf(wallet)).toMatchObject({ spendingXlm: null, balancesAt: 0 })
  })

  it('never shows one spending account’s money as another’s', async () => {
    const wallet = openWallet()
    await refreshBalances(wallet, 'spending-1')
    mockLoadAccount.mockRejectedValue(new Error('network'))
    await refreshBalances(wallet, 'spending-2')

    expect(homeOf(wallet)).toMatchObject({ spending: 'spending-2', spendingXlm: null })
  })
})

describe('prices', () => {
  it('keeps the last price for a day, with its own time on it, when no new one comes', async () => {
    const wallet = openWallet()
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
    mockPrices.mockResolvedValue({ XLM: 0.11 })
    await refreshQuotes(wallet, [xlm])

    mockPrices.mockResolvedValue({ XLM: null })
    now.mockReturnValue(1_000_000 + QUOTE_KEPT_MS - 1)
    await refreshQuotes(wallet, [xlm])
    expect(homeOf(wallet).quotes.XLM).toEqual({ price: 0.11, at: 1_000_000 })

    now.mockReturnValue(1_000_000 + QUOTE_KEPT_MS)
    await refreshQuotes(wallet, [xlm])
    expect(homeOf(wallet).quotes.XLM.price).toBeNull()
  })

  it('forgets the price of something Home no longer shows', async () => {
    const wallet = openWallet()
    updateHome(wallet, { quotes: { 'OLD:issuer': { price: 4, at: 1 } } })
    mockPrices.mockResolvedValue({ XLM: 0.11 })
    await refreshQuotes(wallet, [xlm])
    expect(Object.keys(homeOf(wallet).quotes)).toEqual(['XLM'])
  })
})

describe('history', () => {
  const payment = {
    id: 'op-1', type: 'payment', created_at: '2026-12-17T10:00:00Z', transaction_hash: 'hash-1',
    from: 'someone', to: 'spending-1', amount: '4.0000000', asset_type: 'native',
  }
  const transfer = (id: number, contractId: string) => ({
    id, fromAddress: 'someone', toAddress: 'me', amount: '20000000',
    ledgerClosedAt: '2026-12-17T09:00:00Z', txHash: `hash-i${id}`, contractId,
  })

  it('shows Horizon’s rows without waiting for the slower indexer, then adds the indexer’s', async () => {
    const wallet = openWallet()
    mockOperations.mockResolvedValue({ records: [payment] })
    const slow = later<unknown>()
    global.fetch = jest.fn((url: string) =>
      url.includes('/incoming/') ? slow.promise : Promise.resolve({ ok: true, json: async () => ({ transfers: [] }) }),
    ) as unknown as typeof fetch

    const done = refreshActivity(wallet, 'spending-1')
    await settled()
    expect(homeOf(wallet).activity).toHaveLength(1)

    const unknown = `C${'A'.repeat(51)}WXYZ`
    slow.answer({ ok: true, json: async () => ({ transfers: [transfer(1, getNativeAssetContractId()), transfer(2, unknown)] }) })
    await done
    const rows = homeOf(wallet).activity as TxRecord[]
    expect(rows.map((row) => row.asset).sort()).toEqual(['CAAA…WXYZ', 'XLM', 'XLM'])
  })

  it('shows a payment once when the indexer told of it before Horizon did', async () => {
    const wallet = openWallet()
    const seen = { ...transfer(1, getNativeAssetContractId()), txHash: payment.transaction_hash }
    mockOperations.mockRejectedValue(new Error('network'))
    global.fetch = jest.fn(async (url: string) => ({
      ok: true,
      json: async () => ({ transfers: url.includes('/incoming/') ? [seen] : [] }),
    })) as unknown as typeof fetch
    await refreshActivity(wallet, 'spending-1')
    expect(homeOf(wallet).activity?.map((row) => row.id)).toEqual(['w-1'])

    mockOperations.mockResolvedValue({ records: [payment] })
    global.fetch = jest.fn().mockRejectedValue(new Error('network'))
    await refreshActivity(wallet, 'spending-1')
    expect(homeOf(wallet).activity?.map((row) => row.id)).toEqual(['op-1'])
  })

  it('asks the indexer about this network, whatever its own default is', async () => {
    await refreshActivity(openWallet(), 'spending-1')
    const asked = (global.fetch as jest.Mock).mock.calls.map(([url]) => url)
    expect(asked).toHaveLength(2)
    for (const url of asked) expect(url).toContain('network=testnet')
  })

  it('keeps the remembered rows when neither answers', async () => {
    const wallet = openWallet()
    mockOperations.mockResolvedValue({ records: [payment] })
    await refreshActivity(wallet, 'spending-1')

    mockOperations.mockRejectedValue(new Error('network'))
    global.fetch = jest.fn().mockRejectedValue(new Error('network'))
    await refreshActivity(wallet, 'spending-1')
    expect(homeOf(wallet).activity).toHaveLength(1)
  })

  it('says nothing about a history it has never read', async () => {
    const wallet = openWallet()
    mockOperations.mockRejectedValue(new Error('network'))
    global.fetch = jest.fn().mockRejectedValue(new Error('network'))
    await refreshActivity(wallet, 'spending-1')
    expect(homeOf(wallet).activity).toBeNull()
  })
})

describe('lending', () => {
  const testnetPools = BLEND_LENDING_POOLS_TESTNET.map((pool) => pool.id)
  /** Blend's test USDC supplied to one of its testnet lending pools, as loadBlendPositions gives it. */
  const lent = (poolId: string, deposited: string) => ({
    poolId,
    asset: BLEND_TEST_USDC.contract,
    assetCode: BLEND_TEST_USDC.code,
    deposited,
    bTokenBalance: deposited,
  })

  it('on testnet, reads Blend’s two testnet lending pools for the spending account as well as the wallet', async () => {
    const wallet = openWallet()
    mockLending.mockImplementation(async (holder: string) =>
      holder === 'spending-1' ? [lent(testnetPools[0], '1000000000')] : [lent('configured-pool', '20000000')])

    await refreshLending(wallet, 'spending-1')

    expect(testnetPools).toHaveLength(2)
    expect(mockLending.mock.calls).toEqual([
      [wallet, { strict: true, extraPools: testnetPools }],
      ['spending-1', { strict: true, extraPools: testnetPools }],
    ])
    expect(homeOf(wallet).lending).toEqual([lent('configured-pool', '20000000'), lent(testnetPools[0], '1000000000')])
  })

  it('reads the wallet alone when no spending account is known', async () => {
    const wallet = openWallet()
    await refreshLending(wallet, null)
    expect(mockLending.mock.calls).toEqual([[wallet, { strict: true, extraPools: testnetPools }]])
    expect(homeOf(wallet).lending).toEqual([])
  })

  it('keeps the positions it knew when one holder gives no answer', async () => {
    const wallet = openWallet()
    mockLending.mockImplementation(async (holder: string) => (holder === 'spending-1' ? [lent(testnetPools[1], '5000000')] : []))
    await refreshLending(wallet, 'spending-1')
    expect(homeOf(wallet).lending).toEqual([lent(testnetPools[1], '5000000')])

    mockLending.mockImplementation(async (holder: string) => {
      if (holder === 'spending-1') throw new Error('network')
      return []
    })
    await refreshLending(wallet, 'spending-1')
    expect(homeOf(wallet).lending).toEqual([lent(testnetPools[1], '5000000')])
  })

  it('reads the spending account once when it is the wallet itself', () => {
    expect(lendingReads('wallet-same', 'wallet-same', 'testnet')).toEqual({ holders: ['wallet-same'], extraPools: testnetPools })
  })

  it('on mainnet, reads the spending account as well as the wallet, in Fixed v2.1 and Fixed V2, and no testnet pool', () => {
    const { holders, extraPools } = lendingReads('wallet-main', 'spending-1', 'mainnet')
    expect(holders).toEqual(['wallet-main', 'spending-1'])
    expect(extraPools).toEqual([BLEND_FIXED_V21.id, BLEND_FIXED_V2.id])
    expect(extraPools.filter((id) => testnetPools.includes(id))).toEqual([])
  })

  it('reads the spending account’s positions when Home is read again', async () => {
    const wallet = openWallet()
    const done: string[] = []
    await refreshHome(wallet, 'spending-1', (part) => done.push(part))
    await settled()
    expect(done).toContain('lending')
    expect(mockLending.mock.calls.map(([holder]) => holder)).toEqual([wallet, 'spending-1'])
  })
})

describe('all of it', () => {
  it('does not let a slow part hold up the rest, and prices what turns up', async () => {
    const wallet = openWallet()
    const issuer = getUsdcIssuer()
    const lending = later<[]>()
    mockLending.mockReturnValue(lending.promise)
    mockContractAssets.mockResolvedValue([{ code: 'USDC', issuer, balance: '3.0000000' }])
    mockPrices.mockImplementation(async (assets: { code: string; issuer: string | null }[]) =>
      Object.fromEntries(assets.map(({ code, issuer: by }) => [by ? `${code}:${by}` : code, 1])))

    const done: string[] = []
    expect(await refreshHome(wallet, 'spending-1', (part) => done.push(part))).toBe(true)
    await settled()
    expect(done).toContain('balances')
    expect(done).toContain('quotes')
    expect(done).not.toContain('lending')
    expect(Object.keys(homeOf(wallet).quotes)).toEqual(['XLM', `USDC:${issuer}`])
    // Each asset is asked about once.
    expect(mockPrices.mock.calls.flatMap(([assets]) => assets)).toHaveLength(2)

    lending.answer([])
    await settled()
    expect(done).toContain('lending')
  })
})
