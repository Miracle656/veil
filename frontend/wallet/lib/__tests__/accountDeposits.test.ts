/**
 * What came in to addresses on the spending account (M…), read from Horizon. The
 * answers are as Horizon gave them on testnet for a payment of each kind.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair } from '@stellar/stellar-sdk'

let mockNetwork: 'testnet' | 'mainnet' = 'testnet'
jest.mock('../network', () => ({ ...jest.requireActual('../network'), getNetworkName: () => mockNetwork }))

import { depositsIn } from '../accountDeposits'
import { depositAssets, type DepositAddress } from '../depositAddresses'
import { forgetDeposits } from '../depositsKept'
import { allDepositsSeen, readDeposits, sortDeposits, standingOn, updateAllDeposits, updateDeposits, watchDeposits, type DepositsWatched } from '../muxedDeposits'
import { hashAt, horizonAnswer, horizonPayment, newHorizon, operationId, type Horizon, type Paid } from './fixtures/horizonPayments'

const ME = Keypair.random().publicKey()
const PAYER = Keypair.random().publicKey()
const OTHER = Keypair.random().publicKey()
const BIGGEST = '18446744073709551615'
const pay = (more: Partial<Paid> = {}) => horizonPayment({ to: ME, from: PAYER, id: '102', ledger: 90, ...more })
const found = (operation: ReturnType<typeof pay>) => depositsIn(operation, ME, depositAssets('testnet'))

let horizon: Horizon
/** What Horizon was asked, without the question to the RPC how far the network is. */
const payments = () => horizon.asked.filter((url) => url.includes('/payments'))
beforeEach(() => {
  tip = null
  mockNetwork = 'testnet'
  horizon = newHorizon()
  forgetDeposits()
  localStorage.clear()
  global.fetch = jest.fn((url: string, init?: { body?: string }) => {
    if (!init?.body) return horizonAnswer(horizon, url)
    // The RPC, which has the network's last ledger.
    if (tip === null) return Promise.reject(new TypeError('Failed to fetch'))
    return Promise.resolve({ ok: true, json: async () => ({ result: { sequence: tip } }) })
  }) as unknown as typeof fetch
})
let tip: number | null = null

describe('one operation', () => {
  it.each(['payment', 'path_payment_strict_receive', 'path_payment_strict_send', 'invoke_host_function'] as const)('is a deposit when it is a %s with a number', (kind) => {
    expect(found(pay({ kind, asset: 'USDC', amount: '1.5000000', id: BIGGEST }))).toEqual([{
      eventId: `${operationId(90).padStart(19, '0')}-0000000000`, txHash: hashAt(90), ledger: 90, at: expect.any(String),
      from: PAYER, to: ME, asset: 'USDC', amount: 15_000_000n, id: BIGGEST,
    }])
  })

  it('is each transfer of a contract call by itself', () => {
    const call = pay({ kind: 'invoke_host_function' })
    const [one] = call.asset_balance_changes as object[]
    call.asset_balance_changes = [one, { ...one, to: OTHER }, { ...one, destination_muxed_id: '7', amount: '0.0000001' }]
    expect(found(call).map(({ id, amount }) => [id, amount])).toEqual([['102', 50_000_000n], ['7', 1n]])
    expect(new Set(found(call).map(({ eventId }) => eventId)).size).toBe(2)
  })

  // How a person tries an address with the one wallet they have.
  it('is one when the account pays its own address', () => {
    expect(found(pay({ from: ME })).map(({ from, to, id }) => [from, to, id])).toEqual([[ME, ME, '102']])
  })

  // Breaks: somebody's own token called USDC pays an invoice.
  it.each([
    ['of another issuer with the same code', pay({ asset: 'USDC', issuer: OTHER })],
    ['without a number', pay({ id: undefined })],
    ['to somebody else', pay({ to: OTHER })],
    ['that swaps in the account itself', pay({ kind: 'path_payment_strict_send', from: ME })],
    ['of a contract that moves it from the account to itself', pay({ kind: 'invoke_host_function', from: ME })],
    ['that did not go through', { ...pay(), transaction_successful: false }],
    ['with a number that is not one', { ...pay(), to_muxed_id: '1e3' }],
    ['with a number that is too large', { ...pay(), to_muxed_id: '18446744073709551616' }],
    // Horizon always gives text. A JavaScript number would have lost its last digits.
    ['with a number that is not text', { ...pay(), to_muxed_id: 102 }],
    ['of nothing', pay({ amount: '0.0000000' })],
    ['of an amount that is not one', pay({ amount: 'a lot' })],
    ['that opens the account', { ...pay(), type: 'create_account', account: ME, starting_balance: '5.0000000' }],
    ['of a kind that Veil does not know', { ...pay(), type: 'new_kind' }],
    ['of a contract that tells of nothing', { ...pay({ kind: 'invoke_host_function' }), asset_balance_changes: null }],
    ['of a contract that tells of nonsense', { ...pay({ kind: 'invoke_host_function' }), asset_balance_changes: [null, 5] }],
  ])('is no deposit when it is one %s', (_, operation) => {
    expect(found(operation as ReturnType<typeof pay>)).toEqual([])
  })
})

describe('the whole history', () => {
  const read = (more: object = {}) => readDeposits({ network: 'testnet', contract: ME, ...more })

  it('is read page by page from where the oldest address was made, oldest first', async () => {
    horizon.payments = Array.from({ length: 401 }, (_, i) => pay({ ledger: 50 + i, id: String(i + 1) }))
    const { deposits, end, readTo } = await read({ firstLedger: 60 })
    expect(end).toBe('all')
    expect(deposits.map(({ id }) => id)).toEqual(Array.from({ length: 391 }, (_, i) => String(i + 11)))
    expect(payments()).toHaveLength(2)
    expect(horizon.asked[0]).toContain(`cursor=${BigInt(60) << 32n}`)
    // And from there on the next time, not from the beginning.
    horizon.payments.push(pay({ ledger: 500, id: '999' }))
    const next = await read({ after: readTo })
    expect(next.deposits.map(({ id }) => id)).toEqual(['999'])
    expect(payments()).toHaveLength(3)
  })

  it('has what an account that was closed into it held', async () => {
    horizon.payments = [pay({ kind: 'account_merge', id: '107' })]
    horizon.merged = { [operationId(90)]: '9999.9999900' }
    expect((await read()).deposits).toMatchObject([{ id: '107', asset: 'XLM', amount: 99_999_999_900n }])
  })

  it('is empty for an account that is not open yet', async () => {
    horizon.balances = null
    expect(await read()).toMatchObject({ deposits: [], end: 'all', forgotten: null })
  })

  // Breaks: a moment without an answer, and a payment is passed over for good.
  it('goes on from the last payment that was read when an answer does not come', async () => {
    jest.useFakeTimers()
    try {
      horizon.payments = Array.from({ length: 200 }, (_, i) => pay({ ledger: 50 + i, id: String(i + 1) }))
      let pages = 0
      global.fetch = jest.fn((url: string) => horizonAnswer({ ...horizon, down: ++pages > 1 }, url)) as unknown as typeof fetch
      const reading = read()
      await jest.advanceTimersByTimeAsync(10_000)
      const first = await reading
      expect(first).toMatchObject({ end: 'failed', readTo: first.deposits[199].eventId })
    } finally {
      jest.useRealTimers()
    }
  })

  it('begins again when the network did', async () => {
    horizon.payments = [pay({ ledger: 20, id: '5' })]
    const { deposits, end } = await read({ after: `${operationId(900_000).padStart(19, '0')}-0000000000` })
    expect(end).toBe('all')
    expect(deposits.map(({ id }) => id)).toEqual(['5'])
  })

  // Breaks: Horizon stands still for half an hour, the page says "Waiting for the payment", and somebody pays a second time.
  it('is not whole while Horizon is far behind the network, and what it has is kept', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000)
    horizon.payments = [pay()]
    tip = horizon.latest + 500
    const first = await read()
    expect(first).toMatchObject({ end: 'failed', deposits: [{ id: '102' }] })
    horizon.latest += 495
    expect((await read({ after: first.readTo })).end).toBe('all')
    // An RPC that does not answer says nothing against Horizon.
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 7_200_000)
    tip = null
    expect((await read()).end).toBe('all')
    tip = 1
    await read()
    jest.restoreAllMocks()
  })

  it('is told of as it comes in, to the page that watches', async () => {
    const stop = new AbortController()
    const told: DepositsWatched[] = []
    horizon.payments = [pay({ id: '7' })]
    const watching = watchDeposits({ network: 'testnet', contract: ME, firstLedger: 80, signal: stop.signal, everyMs: 5 }, (now) => told.push(now))
    await new Promise((done) => setTimeout(done, 30))
    horizon.payments.push(pay({ id: '7', ledger: 95 }))
    await new Promise((done) => setTimeout(done, 60))
    stop.abort()
    await watching
    expect(told.at(-1)).toMatchObject({ upToDate: true, forgotten: null, deposits: [{ ledger: 90 }, { ledger: 95 }] })
  })
})

describe('a list with both kinds', () => {
  const WALLET = `C${'A'.repeat(55)}`
  const entry = (on: string, id: string, amount: bigint | null = null) =>
    ({ kind: 'account', on, id, address: '', name: 'Kemi', note: '', asset: 'XLM', amount, madeAt: Date.now(), fromLedger: 80 }) as DepositAddress

  it('looks at the wallet, at the account that is here, and at any other that an address stands on, each once', () => {
    expect(standingOn(WALLET, ME, [entry(ME, '1'), entry(OTHER, '2')])).toEqual([WALLET, ME, OTHER])
    expect(standingOn(WALLET, null, [])).toEqual([WALLET])
  })

  // Breaks: a second look counts the same payment twice, and "Part paid" becomes "Paid".
  it('keeps what came in, counts each payment once, and has it again without the network', async () => {
    const kemi = entry(ME, '102', 100_000_000n)
    horizon.payments = [pay()]
    await updateAllDeposits([ME], [kemi])
    await updateAllDeposits([ME], [kemi])
    expect(sortDeposits([kemi], allDepositsSeen([ME]).deposits).addresses[0].cameIn).toMatchObject({ state: 'part', totals: { XLM: 50_000_000n } })
    horizon.payments.push(pay({ ledger: 95 }))
    const { deposits, end } = await updateAllDeposits([ME], [kemi])
    expect(end).toBe('all')
    expect(sortDeposits([kemi], deposits).addresses[0].cameIn).toMatchObject({ state: 'paid', totals: { XLM: 100_000_000n } })
    horizon.payments.push(pay({ ledger: 97, amount: '0.0000001' }))
    expect(sortDeposits([kemi], (await updateAllDeposits([ME], [kemi])).deposits).addresses[0].cameIn.state).toBe('over')
  })

  it('says that it failed when one of the places gave no answer, and keeps the others', async () => {
    horizon.payments = [pay()]
    const good = global.fetch as unknown as (url: string) => Promise<unknown>
    global.fetch = jest.fn((url: string) => (url.includes(OTHER) ? Promise.reject(new TypeError('Failed to fetch')) : good(url))) as unknown as typeof fetch
    const next = await updateAllDeposits([ME, OTHER], [entry(ME, '102'), entry(OTHER, '5')])
    expect(next).toMatchObject({ end: 'failed', deposits: [{ id: '102', to: ME }] })
  }, 15_000)

  // Breaks: an invoice that was paid in thousands of small payments is "Paid" at the first look and "Part paid" at the next.
  it('adds up the payments that are too many to keep, so that what was paid stays paid', async () => {
    const kemi = entry(ME, '102', 6_000n * 10_000_000n)
    horizon.payments = Array.from({ length: 6_000 }, (_, i) => pay({ ledger: 90 + i, amount: '1.0000000' }))
    horizon.latest = 6_100
    const stands = (deposits: Parameters<typeof sortDeposits>[1]) => {
      const { state, totals } = sortDeposits([kemi], deposits).addresses[0].cameIn
      return [state, totals.XLM]
    }
    const first = await updateDeposits(ME, [kemi])
    expect(stands(first.deposits)).toEqual(['paid', 60_000_000_000n])
    expect(first.kept).toBe(false)
    expect(stands(allDepositsSeen([ME]).deposits)).toEqual(['paid', 60_000_000_000n])
    expect(stands((await updateDeposits(ME, [kemi])).deposits)).toEqual(['paid', 60_000_000_000n])
    horizon.payments.push(pay({ ledger: 6_095, amount: '2.0000000' }))
    expect(stands((await updateDeposits(ME, [kemi])).deposits)).toEqual(['over', 60_020_000_000n])
    expect(stands(allDepositsSeen([ME]).deposits)).toEqual(['over', 60_020_000_000n])
    // Read from the beginning for an older address: nothing is counted twice.
    const older = { ...entry(ME, '5'), fromLedger: 40 }
    expect(stands((await updateDeposits(ME, [kemi, older])).deposits)).toEqual(['over', 60_020_000_000n])
  }, 30_000)

  // Breaks: a list is read back from a file, and its older payments never show.
  it('goes back for an address that is older than what was read', async () => {
    horizon.payments = [pay({ ledger: 50, id: '5' }), pay({ ledger: 90 })]
    expect((await updateDeposits(ME, [entry(ME, '102')])).deposits.map(({ id }) => id)).toEqual(['102'])
    const older = { ...entry(ME, '5'), fromLedger: 40 }
    expect((await updateDeposits(ME, [entry(ME, '102'), older])).deposits.map(({ id }) => id)).toEqual(['5', '102'])
  })
})
