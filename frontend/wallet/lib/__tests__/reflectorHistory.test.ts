/**
 * @jest-environment node
 *
 * Reflector's price records on Stellar testnet: three real ones, and made-up
 * ones for what three cannot show.
 */
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'

import fixture from './fixtures/reflector-records-testnet.json'
import {
  KEYS_A_REQUEST,
  RECORD_MS,
  REFLECTOR_TESTNET,
  ReflectorRecords,
  parseRecord,
  recordKey,
  type ReadEntries,
} from '../reflectorHistory'

const DAY_MS = 24 * 60 * 60_000
/** A minute after a record was due. */
const NOW = 1_797_529_200_000 + 60_000
const NEWEST = Math.floor(NOW / RECORD_MS) * RECORD_MS

/** A record as the contract stores it: a mask of the assets with a price, then their prices with 14 decimals. */
function record(time: number, prices: (number | null)[]): xdr.LedgerEntryData {
  const mask = Buffer.alloc(32)
  const listed: xdr.ScVal[] = []
  prices.forEach((price, n) => {
    if (price === null) return
    mask[n >> 3] |= 1 << (n & 7)
    listed.push(nativeToScVal(BigInt(Math.round(price * 1e6)) * 10n ** 8n, { type: 'i128' }))
  })
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(REFLECTOR_TESTNET).toScAddress(),
      key: xdr.ScVal.scvU64(xdr.Uint64.fromString(String(time))),
      durability: xdr.ContractDataDurability.temporary(),
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('mask'), val: xdr.ScVal.scvBytes(mask) }),
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('prices'), val: xdr.ScVal.scvVec(listed) }),
      ]),
    }),
  )
}

/**
 * Two days of records, every five minutes up to NEWEST, with BTC and ETH
 * priced by `price`; a time it gives null for has no record.
 */
function ledger(price: (time: number) => [number | null, number | null] | null) {
  const entries = new Map<string, xdr.LedgerEntryData>()
  const add = (time: number) => {
    const prices = price(time)
    if (prices) entries.set(recordKey(time).toXDR('base64'), record(time, prices))
  }
  for (let i = 0; i < 576; i++) add(NEWEST - i * RECORD_MS)
  const read = jest.fn(async (keys: xdr.LedgerKey[]) =>
    keys.flatMap((key) => {
      const val = entries.get(key.toXDR('base64'))
      return val ? [{ val }] : []
    }),
  )
  return { read, add }
}

describe('a real record', () => {
  it('is found under the key built for its time', () => {
    for (const r of fixture.records) expect(recordKey(r.time).toXDR('base64')).toBe(r.lookup)
  })

  it('gives the prices its contract’s own price() gave for that time', () => {
    for (const r of fixture.records) {
      const data = xdr.LedgerEntryData.fromXDR(r.entry, 'base64').contractData()
      expect(Number(scValToNative(data.key()))).toBe(r.time)
      const prices = parseRecord(scValToNative(data.val()))
      expect(prices.BTC).toBe(Number(BigInt(r.prices.BTC)) / 1e14)
      expect(prices.ETH).toBe(Number(BigInt(r.prices.ETH)) / 1e14)
    }
  })
})

describe('a record it cannot read', () => {
  it('is refused, not guessed at', () => {
    const shape = 'unexpected shape'
    expect(() => parseRecord(null)).toThrow(shape)
    expect(() => parseRecord({ prices: [1n] })).toThrow(shape)
    // The mask says two prices, and one is listed.
    expect(() => parseRecord({ mask: new Uint8Array([3]), prices: [1n] })).toThrow(shape)
    expect(() => parseRecord({ mask: new Uint8Array([1]), prices: [0n] })).toThrow(shape)
    expect(() => parseRecord({ mask: new Uint8Array([1]), prices: [100] })).toThrow(shape)
  })

  it('may lack an asset, which then has no price', () => {
    expect(parseRecord({ mask: new Uint8Array([2]), prices: [1_500n * 10n ** 14n] })).toEqual({ BTC: null, ETH: 1_500 })
  })
})

describe('reading the records', () => {
  it('asks for two days in requests the RPC takes, then only for what is new', async () => {
    const { read, add } = ledger(() => [46_000, 1_500])
    const records = new ReflectorRecords(read)
    await records.read(NOW)
    expect(read.mock.calls.map(([keys]) => keys.length)).toEqual([KEYS_A_REQUEST, KEYS_A_REQUEST, 176])
    expect(records.lastAt()).toBe(NEWEST)

    add(NEWEST + RECORD_MS)
    await records.read(NOW + RECORD_MS)
    expect(read.mock.calls[3][0].map((key) => key.toXDR('base64'))).toEqual([recordKey(NEWEST + RECORD_MS).toXDR('base64')])
    expect(records.lastAt()).toBe(NEWEST + RECORD_MS)
  })

  it('asks again for a record that was not out yet', async () => {
    let published = false
    const { read, add } = ledger((time) => (time === NEWEST && !published ? null : [46_000, 1_500]))
    const records = new ReflectorRecords(read)
    await records.read(NOW)
    expect(records.lastAt()).toBe(NEWEST - RECORD_MS)
    published = true
    add(NEWEST)
    await records.read(NOW)
    expect(read.mock.calls[3][0]).toHaveLength(1)
    expect(records.lastAt()).toBe(NEWEST)
  })

  it('shares one read between screens that ask at once', async () => {
    const { read } = ledger(() => [46_000, 1_500])
    const records = new ReflectorRecords(read)
    await Promise.all([records.read(NOW), records.read(NOW)])
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('fails when there is no record at all, and when the RPC fails', async () => {
    await expect(new ReflectorRecords(ledger(() => null).read).read(NOW)).rejects.toThrow('no prices')
    const down: ReadEntries = async () => {
      throw new Error('fetch failed')
    }
    await expect(new ReflectorRecords(down).read(NOW)).rejects.toThrow('fetch failed')
  })
})

describe('the chart’s periods', () => {
  it('average the records in each, oldest first, without the first one the two days cut short', async () => {
    const { read } = ledger((time) => [time / 1e9, 1_500])
    const records = new ReflectorRecords(read)
    await records.read(NOW)
    const points = records.points('BTC', 15 * 60_000)
    // 576 records over 193 periods; the oldest holds only one of its three.
    expect(points).toHaveLength(192)
    for (let i = 1; i < points.length; i++) expect(points[i].time - points[i - 1].time).toBe(15 * 60_000)
    // A record dated T is the five minutes before T, so a period's records are
    // dated 5, 10 and 15 minutes after it starts.
    for (const p of points.slice(0, -1)) expect(p.average).toBeCloseTo((p.time + 10 * 60_000) / 1e9, 9)
    // The newest period has two of its three so far.
    const newest = points[points.length - 1]
    expect(newest.average).toBeCloseTo((newest.time + 7.5 * 60_000) / 1e9, 9)
    expect(points.every((p) => p.volume === null && p.trades === null)).toBe(true)
    expect(records.points('BTC', 60 * 60_000).every((p) => p.time % (60 * 60_000) === 0)).toBe(true)
  })

  it('leave out the records an asset has no price in', async () => {
    const { read } = ledger((time) => [46_000, time === NEWEST ? null : 1_500])
    const records = new ReflectorRecords(read)
    await records.read(NOW)
    expect(records.points('ETH', RECORD_MS)).toHaveLength(records.points('BTC', RECORD_MS).length - 1)
  })
})

describe('the change over a day', () => {
  const tenPercent = (time: number): [number, number] => [time === NEWEST ? 110 : 100, 1_500]

  it('is the newest record against the one a day before it', async () => {
    const records = new ReflectorRecords(ledger(tenPercent).read)
    await records.read(NOW)
    expect(records.dayChange('BTC', NOW)).toBeCloseTo(10, 9)
    expect(records.dayChange('ETH', NOW)).toBe(0)
  })

  it('uses one five minutes from it when that record is missing', async () => {
    const records = new ReflectorRecords(ledger((time) => (time === NEWEST - DAY_MS ? null : tenPercent(time))).read)
    await records.read(NOW)
    expect(records.dayChange('BTC', NOW)).toBeCloseTo(10, 9)
  })

  it('is unknown when the newest record is too old to be today’s price, or nothing was read', async () => {
    const records = new ReflectorRecords(ledger(tenPercent).read)
    expect(records.dayChange('BTC', NOW)).toBeNull()
    await records.read(NOW)
    expect(records.dayChange('BTC', NOW + 20 * 60_000)).toBeNull()
  })
})
