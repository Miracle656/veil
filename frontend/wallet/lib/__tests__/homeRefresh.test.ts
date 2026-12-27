/**
 * @jest-environment node
 *
 * Reading Home again. The rule under test: no answer is not a zero, so a part
 * that could not be read keeps what was known, and Home is told.
 */

import { StrKey } from '@stellar/stellar-sdk'

import type { TxRecord } from '../../components/TxDetailSheet'

const mockLoadAccount = jest.fn()
/** Told where to read on from, when it is not asked for the newest. */
const mockOperations = jest.fn()
const mockHorizon = () => ({
  loadAccount: mockLoadAccount,
  operations: () => ({ forAccount: () => ({ limit: () => ({ order: () => ({ call: mockOperations, cursor: (from: string) => ({ call: () => mockOperations(from) }) }) }) }) }),
})
jest.mock('@stellar/stellar-sdk', () => ({
  ...jest.requireActual('@stellar/stellar-sdk'),
  Horizon: { Server: jest.fn(() => mockHorizon()) },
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
/** Tells the page of a payment, as the live stream does. */
let mockStream: (event: object) => void = () => {}
jest.mock('@veil/events', () => ({ createActivityFeed: ({ onEvent }: { onEvent: typeof mockStream }) => ((mockStream = onEvent), { start: () => {}, stop: () => {} }) }))

import { activityRows, hydrateActivityFeed } from '../activityFeed'
import { depositAssets, makeDepositAddress, renameDepositAddress, takeOffDepositAddress } from '../depositAddresses'
import { withDeposits } from '../depositActivity'
import { forgetDeposits } from '../depositsKept'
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
import { closedAt, paymentEvent, rpcAnswer, type Payment, type PaymentEvent } from './fixtures/depositEvents'
import { CALLS, contractCall, payment as paid, swapWithTenth, XLM } from './fixtures/exchange'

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
  sdk.Horizon.Server.mockImplementation(mockHorizon)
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

  describe('a swap with a fee beside it', () => {
    const people = { me: 'spending-1', exchange: 'the exchange', friend: 'a friend', other: 'an offer', issuer: 'an issuer' }
    const told = swapWithTenth(people)
    const [swap, fee] = told.operations
    const inOne = [{ id: swap.id, type: 'swapped', amount: '152277.8529544', exchangeFee: { amount: '152.2778529', asset: 'XLM' } }]
    const row = (id: string, more: Partial<TxRecord>): TxRecord => ({ id, type: 'sent', amount: '1.0000000', asset: 'XLM', counterparty: 'an offer', timestamp: Date.parse(told.at) / 1000, hash: told.hash, ...more })
    /** Horizon answers, and the indexer does not. */
    const answer = (records: object[]) => {
      mockOperations.mockResolvedValue({ records })
      global.fetch = jest.fn().mockRejectedValue(new Error('network'))
    }

    // Breaks: the fee that an earlier visit or the live feed has put on the list stays there as money sent to a stranger.
    it.each([
      ['two rows of the same operations', [row(fee.id, { amount: '152.2778529', counterparty: 'the exchange' }), row(swap.id, { type: 'swapped', amount: '152125.5751015' })]],
      ['the indexer’s row for each offer', [row('w-1', { amount: '0.8807941' }), row('w-2', { amount: '45.1372290' })]],
    ])('is one row once Horizon has told of it, whatever was there before: %s', async (_, before) => {
      const wallet = openWallet()
      updateHome(wallet, { activity: before })
      hydrateActivityFeed([row('live', { hash: 'another', timestamp: Date.now() }), ...before])
      answer([fee, swap])
      await refreshActivity(wallet, 'spending-1')
      expect(homeOf(wallet).activity).toMatchObject([{ id: 'live' }, ...inOne])
    })

    // Breaks: the last row of a long history is a fee without its swap.
    it('is left out when the answer ends in the middle of it', async () => {
      const wallet = openWallet()
      const others = Array.from({ length: 99 }, (_, i) => ({ ...payment, id: `op-${i}`, transaction_hash: `hash-${i}` }))
      answer([...others, fee])
      await refreshActivity(wallet, 'spending-1')
      expect(activityRows()).toHaveLength(99)
      expect(activityRows().map(({ id }) => id)).not.toContain(fee.id)
    })

    // Breaks: while Horizon gives no answer, a swap is told with less than what left, and the fee nowhere.
    it('is told with all that it took by the stream, for as long as Horizon does not answer', async () => {
      const wallet = openWallet()
      answer([])
      await refreshActivity(wallet, 'spending-1')
      const at = { timestamp: Date.parse(told.at) / 1000, hash: told.hash }
      mockStream({ ...at, id: '1', type: 'path_payment', amount: '12.2057378', asset: 'USDC', destAmount: '107.1010101', destAsset: 'XLM', counterparty: 'an offer' })
      mockStream({ ...at, id: '2', type: 'payment_sent', amount: '0.0305908', asset: 'USDC', counterparty: 'the exchange' })
      const whole = [{ id: '1', type: 'swapped', amount: '12.2363286', exchangeFee: { amount: '0.0305908', asset: 'USDC' } }]
      mockOperations.mockRejectedValue(new Error('too many requests'))
      await refreshActivity(wallet, 'spending-1')
      expect(activityRows()).toMatchObject(whole)
      expect(homeOf(wallet).activity).toMatchObject(whole)
    })

    it('is no reason to leave out an answer that is one transaction', async () => {
      const wallet = openWallet()
      answer(Array.from({ length: 100 }, (_, i) => ({ ...payment, ...paid('spending-1', `friend ${i}`, XLM, 1n), id: `op-${i}` })))
      await refreshActivity(wallet, 'spending-1')
      expect(activityRows()).toHaveLength(100)
    })
  })

  // Breaks: money that has just come in goes from the list again, until Horizon has its ledger too.
  it('keeps what the stream told after the last that Horizon had yet', async () => {
    const wallet = openWallet()
    // An operation that is no payment, and is as good as any to know how far Horizon was.
    const last = { ...payment, id: 'op-2', type: 'change_trust', transaction_hash: 'hash-2', created_at: '2026-12-17T10:01:00Z' }
    mockOperations.mockResolvedValue({ records: [last, payment] })
    await refreshActivity(wallet, 'spending-1')
    const at = Date.parse(last.created_at) / 1000
    const told = (id: string, timestamp: number) => mockStream({ id, type: 'payment_received', amount: '7.0000000', asset: 'XLM', counterparty: 'someone', timestamp, hash: `hash-of-${id}` })
    told('op-3', at)
    told('op-4', at + 5)
    await refreshActivity(wallet, 'spending-1')
    // Horizon had op-3's ledger, and has no payment there.
    expect(homeOf(wallet).activity?.map(({ id }) => id)).toEqual(['op-4', 'op-1'])
  })

  // Breaks: somebody whose newest hundred operations moved no money is told that nothing has happened yet.
  it('reads on when the newest operations have nothing to tell', async () => {
    const wallet = openWallet()
    const quiet = Array.from({ length: 100 }, (_, i) => ({ ...payment, id: `op-${200 - i}`, type: 'manage_data', transaction_hash: `hash-${200 - i}` }))
    // The answer can end inside the last transaction, so that one is read again, from the one before it.
    const cut = { ...payment, id: 'op-101', transaction_hash: 'hash-101' }
    mockOperations.mockImplementation(async (from?: string) => ({ records: from ? [cut, payment] : [...quiet.slice(0, 99), cut] }))
    await refreshActivity(wallet, 'spending-1')
    expect(activityRows().map(({ id }) => id)).toEqual(['op-101', 'op-1'])
    expect(mockOperations.mock.calls).toEqual([[], ['op-102']])
  })

  it('has no history to tell of when it could not read on', async () => {
    const wallet = openWallet()
    mockOperations.mockResolvedValueOnce({ records: Array.from({ length: 100 }, (_, i) => ({ ...payment, id: `op-${i}`, type: 'manage_data', transaction_hash: `hash-${i}` })) })
    mockOperations.mockRejectedValue(new Error('network'))
    global.fetch = jest.fn().mockRejectedValue(new Error('network'))
    await refreshActivity(wallet, 'spending-1')
    expect(homeOf(wallet).activity).toBeNull()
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

describe('what came in to deposit addresses', () => {
  const PAYER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3))
  const HASH = 'ab'.repeat(32)
  let nth = 0
  /** A wallet with one deposit address, and what each source tells of it. */
  function shop(name = 'Invoice 104') {
    // A real contract's address: only such a wallet has deposit addresses.
    const wallet = StrKey.encodeContract(Buffer.alloc(32, ++nth))
    homeOf(wallet)
    hydrateActivityFeed([])
    const result = makeDepositAddress(wallet, { name, asset: 'USDC', amount: '5', fromLedger: 90 })
    if (!result.ok) throw new Error(result.reason)
    const sources = { events: [] as PaymentEvent[], transfers: [] as object[] | null, rpc: true }
    global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
      if (init?.body) {
        if (!sources.rpc) throw new TypeError('Failed to fetch')
        return rpcAnswer(init.body, sources.events, 100)
      }
      if (!sources.transfers) throw new TypeError('Failed to fetch')
      return { ok: true, json: async () => ({ transfers: url.includes('/incoming/') ? sources.transfers : [] }) }
    }) as unknown as typeof fetch
    const pay = (more: Partial<Payment> = {}) =>
      paymentEvent({ to: wallet, from: PAYER, id: result.made.id, asset: 'USDC', amount: 5_0000000n, ledger: 95, hash: HASH, ...more })
    return { wallet, id: result.made.id, sources, pay }
  }
  /** The same payment as the indexer tells of it, which does not say which address was paid. */
  const seenByIndexer = (id: number, amount: string, contractId = depositAssets('testnet')[1].contract) => ({
    id, fromAddress: PAYER, toAddress: 'me', amount, ledgerClosedAt: closedAt(95), txHash: HASH, contractId,
  })
  const shown = (wallet: string) => homeOf(wallet).activity?.map((row) => [row.deposit, row.amount, row.asset])

  beforeEach(() => forgetDeposits())

  it('is shown under its name, once, though the indexer tells of the same payment', async () => {
    const { wallet, sources, pay } = shop()
    sources.events = [pay()]
    sources.transfers = [seenByIndexer(1, '50000000')]
    await refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)).toEqual([['Invoice 104', '5', 'USDC']])
    expect(homeOf(wallet).activity?.[0]).toMatchObject({ type: 'received', counterparty: PAYER, hash: HASH, timestamp: Date.parse(closedAt(95)) / 1000 })
    // And the next time, from what is remembered.
    await refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)).toEqual([['Invoice 104', '5', 'USDC']])
  })

  it('is shown while Horizon or the indexer is down', async () => {
    const { wallet, sources, pay } = shop()
    sources.events = [pay()]
    sources.transfers = null
    mockOperations.mockRejectedValue(new Error('network'))
    await refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)).toEqual([['Invoice 104', '5', 'USDC']])
    // The indexer comes back and Horizon does not.
    sources.transfers = [seenByIndexer(1, '50000000')]
    await refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)).toEqual([['Invoice 104', '5', 'USDC']])
  })

  it('takes the place of one payment, not of every one in its transaction', async () => {
    const { wallet, sources, pay } = shop()
    sources.events = [pay()]
    sources.transfers = [seenByIndexer(1, '50000000'), seenByIndexer(2, '50000000'), seenByIndexer(3, '70000000')]
    await refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)?.sort()).toEqual([['Invoice 104', '5', 'USDC'], [undefined, '5.0000000', 'USDC'], [undefined, '7.0000000', 'USDC']].sort())
  })

  // Breaks: each time the page reads its history again, one more payment goes from the list.
  it('takes no second row away when it is done again on the same rows', () => {
    const row = (id: string, more: object = {}) => ({ id, type: 'received' as const, amount: '5', asset: 'USDC', counterparty: PAYER, timestamp: 9, hash: HASH, ...more })
    const place = (BigInt(90) << 32n) + 4097n
    const deposit = row(`d-${String(place).padStart(19, '0')}-0000000000`, { deposit: 'Kemi' })
    const ids = (rows: { id: string }[]) => rows.map(({ id }) => id).sort()
    // As the indexer tells of two equal payments in one transaction.
    let rows = withDeposits([row('w-1'), row('w-2')], [deposit])
    for (let i = 0; i < 3; i++) rows = withDeposits(rows, [deposit])
    expect(ids(rows)).toEqual([deposit.id, 'w-2'])
    // And as Horizon does of one that the person paid with another coin: a swap.
    rows = withDeposits([row(String(place), { type: 'swapped' }), row(String(place + 1n))], [deposit])
    for (let i = 0; i < 3; i++) rows = withDeposits(rows, [deposit])
    expect(ids(rows)).toEqual([String(place + 1n), deposit.id].sort())
    // The row it took the place of is told of again: it stays away.
    expect(ids(withDeposits([...rows, row(String(place), { type: 'swapped' })], [deposit]))).toEqual([String(place + 1n), deposit.id].sort())
  })

  // Breaks: of two sums that one contract call brought, one is on the list twice and the other is gone from it.
  it('takes the place of its own sum when one contract call brought more than that', () => {
    const row = (id: string, amount: string, more: object = {}) => ({ id, type: 'received' as const, amount, asset: 'USDC', counterparty: PAYER, timestamp: 9, hash: HASH, ...more })
    const call = String((BigInt(90) << 32n) + 4097n)
    const deposit = (part: number, amount: string) => row(`d-${call.padStart(19, '0')}-000000000${part}`, amount, { deposit: 'Kemi' })
    const ids = (deposits: TxRecord[]) =>
      withDeposits([row(`${call}.2`, '2.0000000'), row(`${call}.1`, '5.0000000', { asset: 'AQUA' }), row(call, '5.0000000')], deposits).map(({ id }) => id).sort()
    const [five, two] = [deposit(1, '5'), deposit(3, '2')]
    // The other one was paid to the wallet itself, which is no address with a name.
    expect(ids([two])).toEqual([call, `${call}.1`, two.id])
    expect(ids([five])).toEqual([`${call}.1`, `${call}.2`, five.id])
    expect(ids([five, two])).toEqual([`${call}.1`, five.id, two.id])
    // Two parts of one sum are told as they came in.
    expect(ids([deposit(1, '3'), deposit(2, '2')])).toEqual([`${call}.1`, `d-${call.padStart(19, '0')}-0000000001`, `d-${call.padStart(19, '0')}-0000000002`])
  })

  // Paid from the spending account to an address on it. The live feed calls that sent, and the history leaves it out.
  it('is one row when the account paid its own address, and not a second one as sent', () => {
    const place = (BigInt(90) << 32n) + 4097n
    const row = { type: 'received' as const, amount: '1', asset: 'USDC', counterparty: PAYER, timestamp: 9, hash: HASH }
    const own = { ...row, id: `d-${String(place).padStart(19, '0')}-0000000000`, deposit: 'Kemi', toSelf: true }
    expect(withDeposits([{ ...row, id: String(place), type: 'sent' }], [own]).map(({ id }) => id)).toEqual([own.id])
    expect(withDeposits([], [own])).toEqual([own])
  })

  // Breaks: the agent greets somebody with money they received from themselves.
  it('is not told to the agent when it came from the person’s own account, or for something that they gave', async () => {
    const kept = new Map<string, string>()
    const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) }
    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true })
    try {
      const { wallet, sources } = shop()
      const people = { me: 'spending-1', exchange: 'an exchange', friend: 'a friend', other: 'a contract', issuer: 'an issuer' }
      mockOperations.mockResolvedValue({ records: contractCall('spending-1', CALLS.givesTwoForOne(people)).operations })
      sources.transfers = [{ ...seenByIndexer(1, '10000000'), fromAddress: 'spending-1' }]
      await refreshActivity(wallet, 'spending-1')
      expect(kept.get('veil_agent_notification')).toBeUndefined()
      sources.transfers.push(seenByIndexer(2, '20000000'))
      await refreshActivity(wallet, 'spending-1')
      expect(JSON.parse(kept.get('veil_agent_notification')!)).toMatchObject({ amount: '2.00', from: PAYER })
    } finally {
      if (before) Object.defineProperty(globalThis, 'localStorage', before)
      else delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })

  it('is one payment also in a token that the indexer’s rows do not name', async () => {
    const { wallet, sources, pay } = shop()
    sources.events = [pay({ asset: 'EURC' })]
    sources.transfers = [seenByIndexer(1, '50000000', depositAssets('testnet')[2].contract)]
    await refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)).toEqual([['Invoice 104', '5', 'EURC']])
  })

  it('goes by the name as it is now, before the network has answered', async () => {
    const { wallet, id, sources, pay } = shop()
    sources.events = [pay()]
    await refreshActivity(wallet, 'spending-1')
    renameDepositAddress(wallet, id, 'Ada')
    Object.assign(sources, { rpc: false, transfers: null })
    mockOperations.mockRejectedValue(new Error('network'))
    const stopped = jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void) => (void Promise.resolve().then(run), 0)) as never)
    const done = refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)).toEqual([['Ada', '5', 'USDC']])
    await done
    stopped.mockRestore()
  })

  it('stays as a payment without a name once its address is off the list', async () => {
    const { wallet, id, sources, pay } = shop()
    sources.events = [pay()]
    await refreshActivity(wallet, 'spending-1')
    takeOffDepositAddress(wallet, id)
    await refreshActivity(wallet, 'spending-1')
    expect(shown(wallet)).toEqual([[undefined, '5', 'USDC']])
    expect(activityRows()).toHaveLength(1)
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
