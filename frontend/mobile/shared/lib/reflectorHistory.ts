// Copied from frontend/wallet/lib/reflectorHistory.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Bitcoin's and ether's recent prices, from Reflector's contract on Stellar
 * testnet: one of the three sources the price guard reads for them.
 *
 * Every five minutes the contract stores a record of each asset's price, the
 * average over the five minutes before, as a ledger entry of its own keyed by
 * the record's time. Reading those entries takes three requests for two days
 * of records, where asking the contract's price() for each would take
 * hundreds, and price() only reaches back 21 hours. The records are temporary
 * entries: they stay readable for about two days, and Reflector promises one.
 */
import { Address, rpc as SorobanRpc, scValToNative, xdr } from '@stellar/stellar-sdk'

import type { PricePoint } from './perpsMarketData'

export const REFLECTOR_TESTNET = 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63'
/** How often Reflector writes a record. */
export const RECORD_MS = 5 * 60_000
/** Two days of records. */
const RECORDS_KEPT = 576
/** The most entries the RPC gives for one request. */
export const KEYS_A_REQUEST = 200
const DAY_MS = 24 * 60 * 60_000
/** A newest record older than this means Reflector has stopped publishing, or the device's clock is wrong. */
const FRESH_MS = 3 * RECORD_MS
/** Each asset's place in a record. Reflector only ever adds assets to the end of its list. */
const PLACE = { BTC: 0, ETH: 1 } as const
export type ReflectorAsset = keyof typeof PLACE

type Prices = Record<ReflectorAsset, number | null>

const SHAPE = 'Reflector’s price records came in an unexpected shape.'

/** Reads ledger entries; a key with no entry is left out of the answer. */
export type ReadEntries = (keys: xdr.LedgerKey[]) => Promise<{ val: xdr.LedgerEntryData }[]>

/** Ledger entries from a Soroban RPC server. */
export function rpcEntries(rpcUrl: string): ReadEntries {
  const server = new SorobanRpc.Server(rpcUrl)
  return async (keys) => (await server.getLedgerEntries(...keys)).entries
}

/** The key of the record dated `time`, a multiple of five minutes in Unix milliseconds. */
export function recordKey(time: number, contract = REFLECTOR_TESTNET): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: xdr.ScVal.scvU64(xdr.Uint64.fromString(String(time))),
      durability: xdr.ContractDataDurability.temporary(),
    }),
  )
}

/**
 * A record is { mask, prices }: bit n of the mask says asset n has a price
 * in it, and only those prices are listed, in order, with 14 decimals.
 */
export function parseRecord(value: unknown): Prices {
  const { mask, prices } = (value ?? {}) as { mask?: unknown; prices?: unknown }
  if (!(mask instanceof Uint8Array) || !Array.isArray(prices)) throw new Error(SHAPE)
  const has = (n: number) => ((mask[n >> 3] ?? 0) >> (n & 7)) & 1
  let listed = 0
  const at: number[] = []
  for (let n = 0; n < mask.length * 8; n++) at.push(has(n) ? listed++ : -1)
  if (listed !== prices.length || !prices.every((p) => typeof p === 'bigint' && p > 0n)) throw new Error(SHAPE)
  const price = (n: number) => (at[n] === undefined || at[n] < 0 ? null : Number(prices[at[n]]) / 1e14)
  return { BTC: price(PLACE.BTC), ETH: price(PLACE.ETH) }
}

/**
 * The records read so far, by date. A record never changes once written, so
 * each is read once: after the first read only the newest few are asked for.
 */
export class ReflectorRecords {
  private readonly records = new Map<number, Prices>()
  private reading: Promise<void> | null = null
  private readonly readEntries: ReadEntries
  private readonly contract: string

  constructor(readEntries: ReadEntries, contract = REFLECTOR_TESTNET) {
    this.readEntries = readEntries
    this.contract = contract
  }

  /** Reads the records not read yet. Two reads at once share one. Throws when there are none at all. */
  read(now = Date.now()): Promise<void> {
    if (!this.reading) {
      this.reading = this.readNew(now).finally(() => {
        this.reading = null
      })
    }
    return this.reading
  }

  private async readNew(now: number): Promise<void> {
    const newest = Math.floor(now / RECORD_MS) * RECORD_MS
    const oldest = newest - (RECORDS_KEPT - 1) * RECORD_MS
    for (const time of this.records.keys()) if (time < oldest) this.records.delete(time)
    const have = Math.max(oldest - RECORD_MS, ...this.records.keys())
    const wanted: xdr.LedgerKey[] = []
    for (let time = newest; time > have; time -= RECORD_MS) wanted.push(recordKey(time, this.contract))
    const answers: Promise<{ val: xdr.LedgerEntryData }[]>[] = []
    for (let i = 0; i < wanted.length; i += KEYS_A_REQUEST) answers.push(this.readEntries(wanted.slice(i, i + KEYS_A_REQUEST)))
    for (const entries of await Promise.all(answers)) {
      for (const { val } of entries) {
        const data = val.contractData()
        this.records.set(Number(scValToNative(data.key())), parseRecord(scValToNative(data.val())))
      }
    }
    if (this.records.size === 0) throw new Error('Reflector has published no prices on Stellar testnet in the last two days.')
  }

  /**
   * The asset's prices by period, oldest first. A record dated T averages the
   * five minutes before T; a longer period is the mean of the records in it.
   */
  points(asset: ReflectorAsset, intervalMs: number): PricePoint[] {
    const sums = new Map<number, { sum: number; count: number }>()
    for (const [time, prices] of this.records) {
      const price = prices[asset]
      if (price === null) continue
      const start = Math.floor((time - RECORD_MS) / intervalMs) * intervalMs
      const period = sums.get(start) ?? { sum: 0, count: 0 }
      sums.set(start, { sum: period.sum + price, count: period.count + 1 })
    }
    const periods = [...sums].sort(([a], [b]) => a - b)
    // The oldest period is usually cut short by how far back the records go.
    if (periods.length > 1 && periods[0][1].count < intervalMs / RECORD_MS) periods.shift()
    return periods.map(([time, { sum, count }]) => ({ time, average: sum / count, volume: null, trades: null }))
  }

  /**
   * The asset's change over a day, in percent: the newest record against the
   * one a day before it (or failing that, one five minutes either side).
   * Null without both, or when the newest is too old to be today's price.
   */
  dayChange(asset: ReflectorAsset, now = Date.now()): number | null {
    const newest = this.lastAt()
    if (newest === null || now - newest > FRESH_MS) return null
    const last = this.records.get(newest)?.[asset]
    const dayBefore = newest - DAY_MS
    const base = [dayBefore, dayBefore - RECORD_MS, dayBefore + RECORD_MS]
      .map((time) => this.records.get(time)?.[asset])
      .find((price) => price != null)
    return last && base ? ((last - base) / base) * 100 : null
  }

  /** When Reflector last published, in Unix milliseconds: null before anything was read. */
  lastAt(): number | null {
    return this.records.size ? Math.max(...this.records.keys()) : null
  }
}
