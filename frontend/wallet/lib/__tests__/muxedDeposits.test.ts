/**
 * Reading what came in to a wallet's deposit addresses, against an RPC that
 * answers as Stellar's testnet one does: a page at a time, by cursor, for the
 * ledgers it still has.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Address, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk'

import { depositAssets, makeDepositAddress, type DepositAddress, type KnownAsset } from '../depositAddresses'
import { forgetDeposits } from '../depositsKept'
import {
  cameInFor,
  depositIn,
  depositsSeen,
  dismissForgotten,
  MOST_KEPT,
  latestLedger,
  readDeposits,
  sortDeposits,
  updateDeposits,
  watchDeposits,
  type DepositsWatched,
  type MuxedDeposit,
} from '../muxedDeposits'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1))
const PAYER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3))
const [XLM, USDC, EURC] = depositAssets('testnet')
const NEWEST = 18_446_744_073_709_551_615n

// ── Events and an RPC to send them ─────────────────────────────────────────

const base64 = (value: xdr.ScVal) => value.toXDR('base64')
const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
const u64 = (value: bigint) => nativeToScVal(value, { type: 'u64' })

let index = 0
function transfer(
  ledger: number,
  id: bigint | xdr.ScVal | null,
  amount: bigint,
  { asset = XLM, to = WALLET, name = 'transfer', token, from = PAYER }: { asset?: KnownAsset; to?: string; name?: string; token?: string; from?: string } = {},
) {
  const muxed = id === null ? null : typeof id === 'bigint' ? u64(id) : id
  return {
    type: 'contract',
    ledger,
    ledgerClosedAt: new Date(1_797_000_000_000 + ledger * 5_000).toISOString(),
    contractId: asset.contract,
    id: `${String((BigInt(ledger) << 32n) + 4096n).padStart(19, '0')}-${String(index++).padStart(10, '0')}`,
    txHash: String(ledger).padStart(64, '0'),
    topic: [xdr.ScVal.scvSymbol(name), new Address(from).toScVal(), new Address(to).toScVal(), xdr.ScVal.scvString(token ?? asset.event)].map(base64),
    value: base64(muxed === null ? i128(amount) : xdr.ScVal.scvMap([entry('amount', i128(amount)), entry('to_muxed_id', muxed)])),
  }
}
type Event = ReturnType<typeof transfer>

const endOf = (ledger: number) => `${((BigInt(ledger + 1) << 32n) - 1n).toString().padStart(19, '0')}-4294967295`

const chain = {
  oldest: 1,
  latest: 100,
  events: [] as Event[],
  /** Ledgers looked through for one request. */
  stretch: 10_000,
  /** More ledgers than this in one request are refused as too much. */
  most: Infinity,
  /** Each is used up by one request: "down", or a number of ledgers that the node is behind. */
  trouble: [] as ('down' | 'busy' | number)[],
  asked: [] as { method: string; params: Record<string, never> & { startLedger?: number; endLedger?: number; pagination?: { cursor?: string } } }[],
}

const answer = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => ({ jsonrpc: '2.0', id: 1, ...body }) })

async function rpc(_: string, init: { body: string; signal: AbortSignal }) {
  if (init.signal.aborted) throw new DOMException('stopped', 'AbortError')
  const { method, params } = JSON.parse(init.body)
  chain.asked.push({ method, params })
  const trouble = chain.trouble.shift()
  if (trouble === 'down') throw new TypeError('Failed to fetch')
  if (trouble === 'busy') return answer({}, 503)
  const latest = chain.latest - (trouble ?? 0)
  if (method === 'getHealth') return answer({ result: { status: 'healthy', oldestLedger: chain.oldest, latestLedger: latest } })
  if (method === 'getLatestLedger') return answer({ result: { sequence: latest } })

  const { startLedger, endLedger, pagination, filters } = params
  const cursor: string | undefined = pagination.cursor
  if (cursor && startLedger) return answer({ error: { code: -32602, message: 'ledger ranges and cursor cannot both be set' } })
  const start = startLedger ?? Number(BigInt(cursor!.split('-')[0]) >> 32n)
  if (start < chain.oldest || start > latest) {
    return answer({ error: { code: -32600, message: `startLedger must be within the ledger range: ${chain.oldest} - ${latest}` } })
  }
  const last = Math.min(latest, endLedger ? endLedger - 1 : latest)
  if (last - start > chain.most) return answer({ error: { code: -32001, message: '[-32001] request exceeded processing limit threshold' } })
  const looked = Math.min(last, start + chain.stretch)
  const { limit } = pagination
  const events = chain.events
    .filter((event) => event.ledger >= start && event.ledger <= looked && (!cursor || event.id > cursor))
    .filter((event) => filters[0].contractIds.includes(event.contractId))
    .slice(0, limit)
  return answer({ result: { events, cursor: events.length === limit ? events[limit - 1].id : endOf(looked), latestLedger: latest, oldestLedger: chain.oldest } })
}

beforeEach(() => {
  Object.assign(chain, { oldest: 1, latest: 100, events: [], stretch: 10_000, most: Infinity, trouble: [], asked: [] })
  forgetDeposits()
  localStorage.clear()
  global.fetch = rpc as unknown as typeof fetch
  // Nothing here should take longer because it waits.
  jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void, ms: number) => {
    if (ms < 15_000) void Promise.resolve().then(run)
    return 0
  }) as never)
})
afterEach(() => jest.restoreAllMocks())

const read = (options: Partial<Parameters<typeof readDeposits>[0]> = {}) =>
  readDeposits({ network: 'testnet', contract: WALLET, firstLedger: 1, ...options })
const eventsAsked = () => chain.asked.filter(({ method }) => method === 'getEvents')
const amounts = (deposits: MuxedDeposit[]) => deposits.map(({ amount }) => amount)

// ── One event ──────────────────────────────────────────────────────────────

describe('one event', () => {
  const assets = depositAssets('testnet')

  it('is a deposit with its exact amount and number', () => {
    const event = transfer(42, NEWEST, 2n ** 100n + 1n, { asset: USDC })
    expect(depositIn(event, WALLET, assets)).toEqual({
      eventId: event.id, txHash: event.txHash, ledger: 42, at: event.ledgerClosedAt,
      from: PAYER, to: WALLET, asset: 'USDC', amount: 2n ** 100n + 1n, id: '18446744073709551615',
    })
  })

  it.each([
    ['a plain payment to the wallet', transfer(5, null, 5n)],
    ['a number that is text', transfer(5, xdr.ScVal.scvString('7'), 5n)],
    ['a number that is bytes', transfer(5, xdr.ScVal.scvBytes(Buffer.alloc(8, 7)), 5n)],
    ['a number of another size', transfer(5, i128(7n), 5n)],
    ['a payment to somebody else', transfer(5, 7n, 5n, { to: PAYER })],
    ['a payment to itself', transfer(5, 7n, 5n, { from: WALLET })],
    ['another event', transfer(5, 7n, 5n, { name: 'approve' })],
    ['an amount of nothing', transfer(5, 7n, 0n)],
    ['an amount below nothing', transfer(5, 7n, -5n)],
    ['a token that calls itself another', transfer(5, 7n, 5n, { asset: USDC, token: 'native' })],
    ['a contract that is not a known asset', { ...transfer(5, 7n, 5n), contractId: WALLET }],
    ['an event that cannot be read', { ...transfer(5, 7n, 5n), value: 'AAAA' }],
    ['an event with no id', { ...transfer(5, 7n, 5n), id: undefined }],
  ])('is nothing when it is %s', (_, event) => {
    expect(depositIn(event, WALLET, assets)).toBeNull()
  })

  it('is the one that testnet sent on 11 December 2026 for the first W address paid here', () => {
    const event = {
      topic: ['AAAADwAAAAh0cmFuc2Zlcg==', 'AAAAEgAAAAAAAAAAts2RAL32eeCgZB/LDPWeum7L2Eo39v16TM8hI86Sj9k=', 'AAAAEgAAAAE0aigHhKcxhsnb18GfGTItqpvrd6wlJLMvRyhTIGmpLw==', 'AAAADgAAAAZuYXRpdmUAAA=='],
      value: 'AAAAEQAAAAEAAAACAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAATEtAAAAADwAAAAt0b19tdXhlZF9pZAAAAAAFAAAAAAAAACo=',
      contractId: XLM.contract, id: '0026623952512159744-0000000000', type: 'contract', ledger: 6198872,
      ledgerClosedAt: '2026-12-11T19:40:11Z', txHash: '257f5173198b9a90b077b49a45b1aff2caf63eaad469b75aaeaee98482b4edee',
    }
    const paid = Address.fromScVal(xdr.ScVal.fromXDR(event.topic[2], 'base64')).toString()
    expect(depositIn(event, paid, assets)).toMatchObject({ id: '42', amount: 5_000_000n, asset: 'XLM' })
  })
})

// ── A stretch of ledgers ───────────────────────────────────────────────────

describe('reading the ledgers', () => {
  it('asks for transfers of the known assets to this contract, and nothing else', async () => {
    chain.events = [transfer(5, 7n, 1n), transfer(6, 7n, 2n, { asset: USDC }), transfer(7, 7n, 3n, { asset: EURC }), transfer(8, null, 9n)]
    const result = await read()
    expect(result).toMatchObject({ end: 'all', readTo: endOf(100), forgotten: null })
    expect(result.deposits.map(({ asset, amount }) => [asset, amount])).toEqual([['XLM', 1n], ['USDC', 2n], ['EURC', 3n]])
    const { filters } = chain.asked[0].params as unknown as { filters: { type: string; contractIds: string[]; topics: string[][] }[] }
    expect(filters).toHaveLength(1)
    expect(filters[0].contractIds).toEqual([XLM.contract, USDC.contract, EURC.contract])
    expect(filters[0].topics).toEqual([[base64(xdr.ScVal.scvSymbol('transfer')), '*', base64(new Address(WALLET).toScVal()), '*']])
  })

  it('goes on through answers that found nothing, to the last ledger', async () => {
    Object.assign(chain, { latest: 65_000, stretch: 10_000 })
    chain.events = [transfer(64_999, 7n, 5n)]
    expect(await read()).toMatchObject({ end: 'all', deposits: [{ ledger: 64_999 }] })
    expect(eventsAsked().length).toBeGreaterThan(5)
  })

  it('counts each payment once when a page ends in the middle of a ledger', async () => {
    // In the network's last ledger, so that only the full page says that there is more.
    chain.events = Array.from({ length: 2_500 }, (_, i) => transfer(100, 7n, BigInt(i + 1)))
    const result = await read()
    expect(result.end).toBe('all')
    expect(amounts(result.deposits)).toEqual(Array.from({ length: 2_500 }, (_, i) => BigInt(i + 1)))
    // And when the RPC wants to be asked for less at a time.
    Object.assign(chain, { latest: 5_000, most: 700 })
    chain.events = Array.from({ length: 2_500 }, (_, i) => transfer(4_800, 7n, BigInt(i + 1)))
    expect((await read()).deposits).toHaveLength(2_500)
  })

  it('tells each find once, as it comes', async () => {
    Object.assign(chain, { latest: 30_000 })
    chain.events = [transfer(5, 7n, 1n), transfer(25_000, 7n, 2n)]
    const pages: bigint[][] = []
    await read({ onFound: (found) => pages.push(amounts(found)) })
    expect(pages).toEqual([[1n], [2n]])
  })

  it('goes on from where an earlier read stopped', async () => {
    chain.events = [transfer(5, 7n, 1n)]
    const { readTo } = await read()
    chain.latest = 120
    chain.events.push(transfer(110, 7n, 2n))
    chain.asked = []
    expect(amounts((await read({ after: readTo })).deposits)).toEqual([2n])
    expect(chain.asked[0].params.startLedger).toBeUndefined()
    expect(chain.asked[0].params.pagination?.cursor).toBe(readTo)
  })

  it('asks for less when the RPC says that it was too much, and still gets all of it', async () => {
    Object.assign(chain, { latest: 9_000, most: 700 })
    chain.events = [10, 499, 500, 501, 4_000, 8_999].map((ledger) => transfer(ledger, 7n, BigInt(ledger)))
    const result = await read()
    expect(result.end).toBe('all')
    expect(amounts(result.deposits)).toEqual([10n, 499n, 500n, 501n, 4_000n, 8_999n])
  })

  // Breaks: on mainnet, where a refusal costs the RPC 10 seconds of work, the same stretch is refused again and again.
  it('asks for a stretch that was refused only once', async () => {
    Object.assign(chain, { latest: 60_000, most: 6_000 })
    chain.events = [transfer(59_000, 7n, 1n)]
    expect((await read()).deposits).toHaveLength(1)
    const tooWide = eventsAsked().filter(({ params }) => (params.endLedger ?? Infinity) - params.startLedger! > chain.most)
    expect(tooWide).toHaveLength(1)
  })

  // Breaks: a payer waits half a minute for the page of a link that is a day old, while the RPC refuses what it always refuses there.
  it('never asks mainnet for more than it looks through', async () => {
    Object.assign(chain, { latest: 17_280, most: 2_000 })
    const result = await read({ network: 'mainnet' })
    expect(result.end).toBe('all')
    expect(eventsAsked().every(({ params }) => params.endLedger! - params.startLedger! <= 2_000)).toBe(true)
    expect(eventsAsked().length).toBeLessThan(12)
    // And goes on from there: nothing new, and nothing lost.
    expect(await read({ network: 'mainnet', after: result.readTo })).toMatchObject({ end: 'all', readTo: result.readTo, forgotten: null })
  })

  it('gives up on an RPC that finds everything too much', async () => {
    chain.latest = 9_000
    chain.most = -1
    expect(await read()).toEqual({ deposits: [], readTo: null, end: 'failed', forgotten: null })
    expect(eventsAsked().length).toBeLessThan(10)
  })

  it('starts at the oldest ledger there is when the first one is not known', async () => {
    Object.assign(chain, { oldest: 5_000, latest: 6_000 })
    chain.events = [transfer(5_900, 7n, 1n)]
    const result = await read({ firstLedger: null })
    expect(result).toMatchObject({ end: 'all', forgotten: null })
    expect(result.deposits).toHaveLength(1)
  })

  it('reads what is left when the first ledger is forgotten, and says which are gone', async () => {
    Object.assign(chain, { oldest: 5_000, latest: 6_000 })
    chain.events = [transfer(5_900, 7n, 1n)]
    const result = await read({ firstLedger: 4_000 })
    expect(result.end).toBe('all')
    expect(result.deposits).toHaveLength(1)
    expect(result.forgotten).toEqual({ from: 4_000, to: 5_001 })
  })

  it('says the same when it was away for longer than the network remembers', async () => {
    const { readTo } = await read()
    Object.assign(chain, { oldest: 5_000, latest: 6_000 })
    expect((await read({ after: readTo })).forgotten).toEqual({ from: 101, to: 5_001 })
  })

  it('has nothing new, and loses no place, when this node is behind', async () => {
    chain.events = [transfer(97, 7n, 1n)]
    const { readTo } = await read()
    chain.trouble = [3]
    expect(await read({ after: readTo })).toEqual({ deposits: [], readTo, end: 'all', forgotten: null })
  })

  it('starts at the last ledger when the first one is not there yet', async () => {
    chain.events = [transfer(100, 7n, 1n)]
    expect(await read({ firstLedger: 103 })).toMatchObject({ end: 'all', forgotten: null, deposits: [{ ledger: 100 }] })
  })

  it('starts over when the test network did', async () => {
    chain.events = [transfer(60, 7n, 1n)]
    const result = await read({ after: endOf(6_000_000) })
    expect(result).toMatchObject({ end: 'all', readTo: endOf(100), forgotten: null, deposits: [{ ledger: 60 }] })
  })

  it('tries again when the RPC does not answer, and keeps what it has when that does not help', async () => {
    chain.events = [transfer(5, 7n, 1n), transfer(25_000, 7n, 2n)]
    chain.latest = 30_000
    chain.trouble = ['down', 'busy']
    expect((await read()).deposits).toHaveLength(2)

    chain.trouble = [0, 'down', 'busy', 'down']
    const broken = await read()
    expect(broken).toMatchObject({ end: 'failed', deposits: [{ amount: 1n }] })
    // The next one goes on from there.
    expect(amounts((await read({ after: broken.readTo })).deposits)).toEqual([2n])
  })

  it('stops when it is told to', async () => {
    chain.latest = 60_000
    const stop = new AbortController()
    chain.events = [transfer(5, 7n, 1n)]
    const result = await read({ signal: stop.signal, onFound: () => stop.abort() })
    expect(result).toMatchObject({ end: 'stopped', deposits: [{ amount: 1n }] })
    expect(result.readTo).not.toBeNull()
    expect(chain.asked).toHaveLength(1)
    expect((await read({ signal: stop.signal })).end).toBe('stopped')
    expect(chain.asked).toHaveLength(1)
  })

  it('does not go round and round with an RPC that never gets further', async () => {
    let asked = 0
    global.fetch = (async () => {
      asked++
      return answer({ result: { events: [], cursor: endOf(50), latestLedger: 100 } })
    }) as unknown as typeof fetch
    expect(await read()).toMatchObject({ end: 'failed', readTo: endOf(50) })
    expect(asked).toBe(2)
  })

  it('does not throw at an answer it does not know', async () => {
    global.fetch = (async () => answer({ result: { something: 'else' } })) as unknown as typeof fetch
    expect((await read()).end).toBe('failed')
    expect((await read({ firstLedger: null })).end).toBe('failed')
    expect((await read({ contract: 'not a contract' })).end).toBe('failed')
  })

  it('knows the last ledger, or null when nobody answers', async () => {
    expect(await latestLedger('testnet')).toBe(100)
    chain.trouble = ['down']
    expect(await latestLedger('testnet')).toBeNull()
  })
})

describe('waiting for a payment', () => {
  it('says when it came, says when the network cannot be read, and stops when told', async () => {
    const stop = new AbortController()
    const told: DepositsWatched[] = []
    await watchDeposits({ network: 'testnet', contract: WALLET, firstLedger: 1, signal: stop.signal, everyMs: 3_000 }, (now) => {
      told.push(now)
      if (told.length === 1) chain.trouble = ['down', 'down', 'down']
      if (told.length === 3) {
        chain.latest = 105
        chain.events.push(transfer(103, 7n, 1n))
      }
      if (told.length === 4) stop.abort()
    })
    expect(told.map(({ deposits, upToDate }) => [deposits.length, upToDate])).toEqual([[0, true], [0, false], [0, true], [1, true]])
  })
})

// ── What is kept on the device ─────────────────────────────────────────────

describe('what was seen', () => {
  const make = (name: string, fromLedger: number | null): DepositAddress => {
    const result = makeDepositAddress(WALLET, { name, fromLedger })
    if (!result.ok) throw new Error(result.reason)
    return result.made
  }
  const paid = (address: DepositAddress, ledger: number, amount: bigint) => transfer(ledger, BigInt(address.id), amount)

  it('stays after the network forgot it, and is not asked for again', async () => {
    const ada = make('Ada', 50)
    chain.events = [paid(ada, 60, 5n)]
    expect(await updateDeposits(WALLET, [ada])).toMatchObject({ end: 'all', kept: true, from: 50, deposits: [{ amount: 5n }] })
    expect(chain.asked[0].params.startLedger).toBe(50)

    Object.assign(chain, { oldest: 90, latest: 210_000, events: [], asked: [] })
    const later = await updateDeposits(WALLET, [ada])
    expect(amounts(later.deposits)).toEqual([5n])
    expect(chain.asked[0].params.startLedger).toBeUndefined()
    expect(depositsSeen(WALLET).deposits).toEqual(later.deposits)
  })

  it('looks further back when an older address joins the list', async () => {
    const bob = make('Bob', 80)
    const ada = make('Ada', 10)
    chain.events = [paid(ada, 20, 1n), paid(bob, 90, 2n)]
    expect(amounts((await updateDeposits(WALLET, [bob])).deposits)).toEqual([2n])
    expect(amounts((await updateDeposits(WALLET, [bob, ada])).deposits)).toEqual([1n, 2n])
    expect(depositsSeen(WALLET).from).toBe(10)
  })

  it('keeps payments to numbers that are not on the list, for when they are', async () => {
    const ada = make('Ada', 10)
    chain.events = [transfer(20, 12345n, 1n)]
    await updateDeposits(WALLET, [ada])
    expect(sortDeposits([ada], depositsSeen(WALLET).deposits).unknown).toHaveLength(1)
  })

  it('notes the ledgers that nobody looked in, until that is dismissed', async () => {
    const ada = make('Ada', 10)
    await updateDeposits(WALLET, [ada])
    Object.assign(chain, { oldest: 5_000, latest: 6_000 })
    expect((await updateDeposits(WALLET, [ada])).forgotten).toEqual({ from: 101, to: 5_001 })
    expect((await updateDeposits(WALLET, [ada])).forgotten).toEqual({ from: 101, to: 5_001 })
    dismissForgotten(WALLET)
    expect((await updateDeposits(WALLET, [ada])).forgotten).toBeNull()
  })

  it('keeps what it knows when the RPC is down', async () => {
    const ada = make('Ada', 50)
    chain.events = [paid(ada, 60, 5n)]
    const before = await updateDeposits(WALLET, [ada])
    chain.trouble = ['down', 'down', 'down']
    expect(await updateDeposits(WALLET, [ada])).toMatchObject({ end: 'failed', deposits: before.deposits, readTo: before.readTo })
  })

  it('asks nothing while there is no address', async () => {
    expect(await updateDeposits(WALLET, [])).toMatchObject({ end: 'all', deposits: [] })
    expect(chain.asked).toHaveLength(0)
  })

  it('shows what came in when storage is full, and says that it is not kept', async () => {
    const ada = make('Ada', 50)
    chain.events = [paid(ada, 60, 5n)]
    const set = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(await updateDeposits(WALLET, [ada])).toMatchObject({ kept: false, deposits: [{ amount: 5n }] })
    expect(depositsSeen(WALLET).deposits).toHaveLength(1)
    set.mockRestore()
  })

  it('keeps a real payment to a named address, however many crumbs were sent', async () => {
    const ada = make('Ada', 50)
    chain.events = Array.from({ length: MOST_KEPT }, (_, i) => transfer(60 + Math.floor(i / 500), 999n, 1n))
    await updateDeposits(WALLET, [ada])
    const before = depositsSeen(WALLET).readTo!
    chain.latest = 110
    chain.events.push(paid(ada, 105, 50_000_000n))
    const now = await updateDeposits(WALLET, [ada])
    expect(cameInFor(ada, now.deposits).state).toBe('paid')
    expect(now.kept).toBe(false)
    expect(now.readTo! > before).toBe(true)

    // The network forgets it, and this device does not.
    Object.assign(chain, { oldest: 200_000, latest: 320_000, events: [] })
    const later = await updateDeposits(WALLET, [ada])
    expect(cameInFor(ada, later.deposits).state).toBe('paid')
    expect(depositsSeen(WALLET).deposits).toHaveLength(MOST_KEPT)
    // Said for as long as there is no more room.
    expect(later.kept).toBe(false)
  })

  it('drops the smallest payments to numbers that nobody named first', async () => {
    const ada = make('Ada', 50)
    chain.events = [
      paid(ada, 60, 1n),
      transfer(61, 998n, 9n),
      ...Array.from({ length: MOST_KEPT }, () => transfer(62, 999n, 1n)),
    ]
    await updateDeposits(WALLET, [ada])
    const { deposits } = depositsSeen(WALLET)
    expect(deposits).toHaveLength(MOST_KEPT)
    expect(cameInFor(ada, deposits).state).toBe('paid')
    expect(deposits.some(({ id }) => id === '998')).toBe(true)
  })

  describe('with an address whose ledger is not known', () => {
    const DAY = 86_400_000
    const daysAgo = (address: DepositAddress, days: number) => ({ ...address, madeAt: Date.now() - days * DAY })

    it('says what the network has forgotten, for a list that was read back from a file', async () => {
      Object.assign(chain, { oldest: 200_000, latest: 320_000 })
      const list = [daysAgo(make('Ada', 1_000), 20), daysAgo(make('Bola', null), 20)]
      chain.events = [paid(list[1], 250_000, 1n)]
      const now = await updateDeposits(WALLET, list)
      expect(now.forgotten).not.toBeNull()
      expect(amounts(now.deposits)).toEqual([1n])
    })

    it('gives no false alarm for one that was made just now', async () => {
      Object.assign(chain, { oldest: 200_000, latest: 320_000 })
      const ada = make('Ada', null)
      expect((await updateDeposits(WALLET, [ada])).forgotten).toBeNull()
      expect((await updateDeposits(WALLET, [ada])).forgotten).toBeNull()
    })

    it('nor when an old one beside it was looked at all the time', async () => {
      Object.assign(chain, { oldest: 200_000, latest: 320_000 })
      const ada = daysAgo(make('Ada', 210_000), 20)
      await updateDeposits(WALLET, [ada])
      Object.assign(chain, { oldest: 300_000, latest: 420_000 })
      expect((await updateDeposits(WALLET, [ada, make('Bola', null)])).forgotten).toBeNull()
    })

    it('and says so when nobody looked at the old one for too long', async () => {
      Object.assign(chain, { oldest: 200_000, latest: 320_000 })
      const ada = daysAgo(make('Ada', 210_000), 20)
      await updateDeposits(WALLET, [ada])
      Object.assign(chain, { oldest: 330_000, latest: 450_000 })
      expect((await updateDeposits(WALLET, [ada, make('Bola', null)])).forgotten).not.toBeNull()
    })
  })

  it.each(['{', '{"version":2}', '{"version":1,"deposits":[{"amount":"x"},null],"readTo":"x","from":5}'])('reads all of it again when %s is what was kept', async (text) => {
    localStorage.setItem(`veil_deposits:testnet:seen:${WALLET}`, text)
    expect(depositsSeen(WALLET)).toEqual({ deposits: [], from: null, readTo: null, forgotten: null })
    const ada = make('Ada', 50)
    chain.events = [paid(ada, 60, 5n)]
    expect((await updateDeposits(WALLET, [ada])).deposits).toHaveLength(1)
  })
})

// ── Sorting ────────────────────────────────────────────────────────────────

describe('which address was paid', () => {
  let n = 0
  const came = (id: string, amount: bigint, asset: MuxedDeposit['asset'] = 'XLM'): MuxedDeposit => ({
    eventId: `${++n}`.padStart(5, '0'), txHash: `${n}`, ledger: n, at: '', from: PAYER, to: WALLET, asset, amount, id,
  })
  const ask = (asset: MuxedDeposit['asset'] | null, amount: bigint | null) => ({ id: '7', asset, amount })

  it('says how far each one is, to the last unit', () => {
    const asked = ask('XLM', 100n)
    expect(cameInFor(asked, []).state).toBe('waiting')
    expect(cameInFor(asked, [came('7', 99n)]).state).toBe('part')
    expect(cameInFor(asked, [came('7', 99n), came('7', 1n)]).state).toBe('paid')
    expect(cameInFor(asked, [came('7', 99n), came('7', 2n)])).toMatchObject({ state: 'over', totals: { XLM: 101n } })
  })

  it('adds amounts that a JavaScript number cannot hold', () => {
    const large = 2n ** 62n
    expect(cameInFor(ask('XLM', 2n * large + 1n), [came('7', large), came('7', large)]).state).toBe('part')
    expect(cameInFor(ask('XLM', 2n * large + 1n), [came('7', large), came('7', large), came('7', 1n)]).state).toBe('paid')
  })

  it('does not count another asset, and does not hide it', () => {
    const wrong = came('7', 100n, 'USDC')
    expect(cameInFor(ask('XLM', 100n), [wrong])).toEqual({ state: 'waiting', deposits: [], totals: {}, others: [wrong] })
    expect(cameInFor(ask('XLM', null), [wrong]).state).toBe('waiting')
  })

  it('is paid at the first deposit when no amount was asked for', () => {
    expect(cameInFor(ask(null, null), [came('7', 1n, 'EURC')])).toMatchObject({ state: 'paid', totals: { EURC: 1n }, others: [] })
    expect(cameInFor(ask('USDC', null), [came('7', 1n, 'USDC'), came('7', 5n, 'USDC')])).toMatchObject({ state: 'paid', totals: { USDC: 6n } })
  })

  it('counts an event once, and gives each address its own', () => {
    const twice = came('7', 60n)
    const theirs = came('8', 1n)
    const stray = came('9', 1n)
    const list = [{ ...ask('XLM', 100n), on: WALLET }, { id: '8', on: WALLET, asset: null, amount: null }] as DepositAddress[]
    const sorted = sortDeposits(list, [twice, twice, theirs, stray])
    expect(sorted.addresses.map(({ address, cameIn }) => [address.id, cameIn.state, cameIn.deposits.length])).toEqual([['7', 'part', 1], ['8', 'paid', 1]])
    expect(sorted.unknown).toEqual([stray])
  })

  // Breaks: a payment to the same number on another account or contract is shown under a name that is not its own.
  it('goes by what was paid as well as by the number', () => {
    const elsewhere = { ...came('7', 100n), to: PAYER }
    const sorted = sortDeposits([{ ...ask('XLM', 100n), on: WALLET }] as DepositAddress[], [elsewhere])
    expect(sorted.addresses[0].cameIn.state).toBe('waiting')
    expect(sorted.unknown).toEqual([elsewhere])
  })
})
