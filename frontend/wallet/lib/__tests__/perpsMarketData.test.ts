/**
 * @jest-environment node
 */
import { StrKey, nativeToScVal, rpc as SorobanRpc, xdr } from '@stellar/stellar-sdk'

import fixtures from './fixtures/perps-market-data-testnet.json'
import perpsFixtures from './fixtures/perps-testnet.json'
import reflectorFixture from './fixtures/reflector-records-testnet.json'

const mockEntries = jest.fn()
// Reflector's records come from this instead of the RPC.
jest.mock('../reflectorHistory', () => ({
  ...jest.requireActual('../reflectorHistory'),
  rpcEntries: () => (keys: unknown) => mockEntries(keys),
}))

import {
  DAY_MS,
  REFLECTOR_FAILED,
  candlesUrl,
  change24h,
  chartWords,
  cursorLedger,
  joinTrades,
  parseCandles,
  parseTradeEvent,
  periodsFor,
  readDayChange,
  readPrices,
  readTrades,
  type RawMarketEvent,
} from '../perpsMarketData'
import { NotListedError } from '../perps'
import { DEFAULT_MARKET, type PerpsMarketInfo } from '../perpsMarkets'
import { parseInspection } from '../priceGuard'

const HOUR_MS = 60 * 60_000

/** A captured event as the RPC client hands it over. */
const event = (raw: (typeof fixtures.events)[number]): RawMarketEvent => ({
  topic: raw.topic.map((t) => xdr.ScVal.fromXDR(t, 'base64')),
  value: xdr.ScVal.fromXDR(raw.value, 'base64'),
  ledger: raw.ledger,
  ledgerClosedAt: raw.ledgerClosedAt,
  txHash: raw.txHash,
})

describe('candles from Stellar’s exchange', () => {
  it('asks Horizon for XLM against Circle’s USDC, newest first', () => {
    const url = new URL(candlesUrl(15 * 60_000))
    expect(url.origin).toBe('https://horizon.stellar.org')
    expect(url.pathname).toBe('/trade_aggregations')
    expect(url.searchParams.get('base_asset_type')).toBe('native')
    expect(url.searchParams.get('counter_asset_code')).toBe('USDC')
    expect(url.searchParams.get('counter_asset_issuer')).toBe('GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')
    expect(url.searchParams.get('resolution')).toBe('900000')
    expect(url.searchParams.get('order')).toBe('desc')
  })

  it('reads a real answer, oldest first, with each period’s average price', () => {
    const candles = parseCandles(fixtures.candles)
    expect(candles).toHaveLength(30)
    for (let i = 1; i < candles.length; i++) expect(candles[i].time - candles[i - 1].time).toBe(HOUR_MS)
    const newest = fixtures.candles._embedded.records[0]
    const last = candles[candles.length - 1]
    expect(last.time).toBe(Number(newest.timestamp))
    expect(last.average).toBe(Number(newest.avg))
    expect(last.volume).toBe(Number(newest.base_volume))
    expect(last.trades).toBe(Number(newest.trade_count))
    // Each period's average sits inside its own range.
    for (const c of candles) {
      expect(c.average).toBeGreaterThanOrEqual(c.low)
      expect(c.average).toBeLessThanOrEqual(c.high)
    }
  })

  it('drops a period it cannot read, and refuses an answer of the wrong shape', () => {
    const records = fixtures.candles._embedded.records.slice(0, 3)
    const broken = [{ ...records[0], avg: 'n/a' }, records[1], records[2]]
    expect(parseCandles({ _embedded: { records: broken } })).toHaveLength(2)
    expect(() => parseCandles({ records })).toThrow('unexpected shape')
    expect(() => parseCandles(null)).toThrow('unexpected shape')
  })

  it('measures the day’s change against the period a day before the latest', () => {
    const candles = parseCandles(fixtures.candles)
    const last = candles[candles.length - 1]
    const dayBefore = candles.find((c) => c.time === last.time - DAY_MS)!
    const now = last.time + 30 * 60_000
    expect(change24h(candles, now)).toBeCloseTo(((last.average - dayBefore.average) / dayBefore.average) * 100, 10)
  })

  it('gives no change when the periods do not reach back a day', () => {
    const candles = parseCandles(fixtures.candles).slice(-12)
    expect(change24h(candles, candles[candles.length - 1].time)).toBeNull()
    expect(change24h([], Date.now())).toBeNull()
  })
})

describe('the market’s trades, from its events', () => {
  it('reads real openings and closings, and skips the pool being funded', () => {
    const [funded, opened, closed, openedShort, closedShort] = fixtures.events.map(event)
    expect(parseTradeEvent(funded)).toBeNull()

    expect(parseTradeEvent(opened)).toEqual({
      kind: 'opened',
      id: 1n,
      owner: 'GCUDJVB7XYPYOX6QUJVQSVWFX35FUTBKDCFEOJVJ6AI2DMGGDFXMPGMK',
      long: true,
      size: 250_000_000n,
      price: 11_959_930_029_850n,
      pnl: null,
      amount: null,
      ledger: 6297937,
      at: '2026-12-17T13:15:39Z',
      txHash: fixtures.events[1].txHash,
    })
    expect(parseTradeEvent(closed)).toMatchObject({ kind: 'closed', id: 1n, long: null, size: null, pnl: 0n, amount: 49_499_986n })
    expect(parseTradeEvent(openedShort)).toMatchObject({ kind: 'opened', id: 2n, long: false, size: 20_000_000n })
    expect(parseTradeEvent(closedShort)).toMatchObject({ kind: 'closed', id: 2n, amount: 9_959_997n })
  })

  it('gives each closing its side and size from the opening, newest first', () => {
    const trades = joinTrades(
      fixtures.events
        .map(event)
        .map(parseTradeEvent)
        .filter((t) => t !== null),
    )
    expect(trades.map((t) => `${t.kind} ${t.id}`)).toEqual(['closed 2', 'opened 2', 'closed 1', 'opened 1'])
    expect(trades[0]).toMatchObject({ long: false, size: 20_000_000n })
    expect(trades[2]).toMatchObject({ long: true, size: 250_000_000n })
  })

  it('refuses a trade it cannot read', () => {
    const opened = event(fixtures.events[1])
    const noId = { ...opened, value: xdr.ScVal.scvMap([]) }
    expect(() => parseTradeEvent(noId)).toThrow('unexpected shape')
    const noOwner = { ...opened, topic: [opened.topic[0]] }
    expect(() => parseTradeEvent(noOwner)).toThrow('unexpected shape')
    const other = { ...opened, topic: [nativeToScVal('upgraded', { type: 'symbol' })] }
    expect(parseTradeEvent(other)).toBeNull()
  })

  it('reads the ledger an events cursor stands at', () => {
    expect(cursorLedger('0027021511864877055-4294967295')).toBe(6291435)
    expect(cursorLedger(`${(6298721n << 32n).toString().padStart(19, '0')}-0000000001`)).toBe(6298721)
    expect(cursorLedger('')).toBeNull()
    expect(cursorLedger('later')).toBeNull()
  })

  describe('of a contract that is not the market listed', () => {
    afterEach(() => jest.restoreAllMocks())

    it('reads none, though it has some', async () => {
      const net = { rpcUrl: 'https://rpc.invalid', networkPassphrase: 'Test SDF Network ; September 2015' }
      // The deployed XLM market answers, but this listing names another guard for it.
      const listing = { ...DEFAULT_MARKET, guard: StrKey.encodeContract(Buffer.alloc(32, 3)) }
      jest
        .spyOn(SorobanRpc.Server.prototype, 'simulateTransaction')
        .mockResolvedValue({ transactionData: {}, result: { retval: xdr.ScVal.fromXDR(perpsFixtures.market, 'base64') } } as never)
      jest.spyOn(SorobanRpc.Server.prototype, 'getHealth').mockResolvedValue({ status: 'healthy', latestLedger: 100, oldestLedger: 1 } as never)
      const events = fixtures.events.map(event)
      jest.spyOn(SorobanRpc.Server.prototype, 'getEvents').mockResolvedValue({ events, cursor: '', latestLedger: 100 } as never)
      await expect(readTrades(net, listing)).rejects.toThrow(NotListedError)
    })
  })
})

describe('the guard’s working, from a real inspect()', () => {
  it('names each oracle’s reading and the price every trade uses', () => {
    const inspection = parseInspection(xdr.ScVal.fromXDR(fixtures.inspection, 'base64'), DEFAULT_MARKET.sources)
    expect(inspection.verdict).toBe('Accepted')
    expect(inspection.readings.map((r) => r.source)).toEqual(['Reflector', 'RedStone', 'Chainlink'])
    expect(inspection.readings.every((r) => r.state === 'Fresh')).toBe(true)
    for (const r of inspection.readings) {
      expect(r.price).not.toBeNull()
      expect(r.time).toBeGreaterThan(1_790_000_000)
    }
    // The guard's price is the middle of the three.
    const prices = inspection.readings.map((r) => r.price!).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    expect(inspection.price).toBe(prices[1])
    expect(inspection.timestamp).toBeGreaterThan(1_790_000_000)
  })

  it('refuses an answer of the wrong shape', () => {
    expect(() => parseInspection(xdr.ScVal.scvVoid(), DEFAULT_MARKET.sources)).toThrow('unexpected shape')
    const wrongVerdict = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('price'), val: xdr.ScVal.scvVoid() }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('readings'), val: xdr.ScVal.scvVec([]) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('timestamp'), val: nativeToScVal(1n, { type: 'u64' }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('verdict'), val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Maybe')]) }),
    ])
    expect(() => parseInspection(wrongVerdict, DEFAULT_MARKET.sources)).toThrow('(verdict)')
  })
})

describe('BTC and ETH, from Reflector’s records', () => {
  const BTC: PerpsMarketInfo = { ...DEFAULT_MARKET, slug: 'btc', code: 'BTC', name: 'Bitcoin', digits: 2, chart: { source: 'reflector', asset: 'BTC' } }
  afterEach(() => jest.restoreAllMocks())

  it('offers no daily periods, since the records reach back two days', () => {
    expect(periodsFor(BTC).map((p) => p.label)).toEqual(['5m', '15m', '1h'])
    expect(periodsFor(DEFAULT_MARKET).map((p) => p.label)).toEqual(['5m', '15m', '1h', '1D'])
  })

  it('says where each chart’s prices come from', () => {
    expect(chartWords(BTC).about).toBe('BTC’s average price on major exchanges, published on Stellar testnet by Reflector every 5 minutes.')
    expect(chartWords(DEFAULT_MARKET).about).toBe('XLM/USDC average trade price on Stellar’s mainnet exchange.')
    expect(chartWords(DEFAULT_MARKET).line).toBe('XLM’s last day on Stellar’s mainnet exchange')
    expect(chartWords(BTC).line).toBe('BTC’s last day on major exchanges, from Reflector')
  })

  it('says plainly when the records cannot be read', async () => {
    mockEntries.mockRejectedValue(new Error('fetch failed'))
    await expect(readPrices(BTC, 5 * 60_000)).rejects.toThrow(REFLECTOR_FAILED)
    await expect(readDayChange(BTC)).rejects.toThrow(REFLECTOR_FAILED)
  })

  it('draws real records, each the five minutes before its time', async () => {
    const newest = Math.max(...reflectorFixture.records.map((r) => r.time))
    jest.spyOn(Date, 'now').mockReturnValue(newest + 60_000)
    mockEntries.mockImplementation(async (keys: xdr.LedgerKey[]) => {
      const wanted = new Set(keys.map((k) => k.toXDR('base64')))
      return reflectorFixture.records
        .filter((r) => wanted.has(r.lookup))
        .map((r) => ({ val: xdr.LedgerEntryData.fromXDR(r.entry, 'base64') }))
    })
    const points = await readPrices(BTC, 5 * 60_000)
    const oldestFirst = [...reflectorFixture.records].sort((a, b) => a.time - b.time)
    expect(points.map((p) => p.time)).toEqual(oldestFirst.map((r) => r.time - 5 * 60_000))
    expect(points.map((p) => p.average)).toEqual(oldestFirst.map((r) => Number(BigInt(r.prices.BTC)) / 1e14))
    // The third record is 12 hours old: there is none a day before the newest.
    expect(await readDayChange(BTC)).toBeNull()
  })
})
