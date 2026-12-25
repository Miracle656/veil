// Copied from frontend/wallet/lib/sep40.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Reading a SEP-40 price feed.
 *
 * SEP-40 is Stellar's interface for price oracles: `lastprice(asset)` gives
 * the latest `PriceData { price, timestamp }`, or nothing, and `decimals()`
 * says how many decimals every price has. Veil's price guard
 * (lib/priceGuard.ts) is one such feed; the oracle a Blend pool prices with is
 * another.
 *
 * A feed is read through simulation and scValToNative, never through a client
 * generated from its contract spec: RedStone's spec leaves out the PriceData
 * type its `lastprice` returns, so a generated client cannot decode the
 * answer. Reading is a simulation: no transaction, no fee and no key.
 */
import { Account, Address, Contract, TransactionBuilder, rpc as SorobanRpc, scValToNative, xdr } from '@stellar/stellar-sdk'

import { rpcOptions } from './rpcOptions'

/** What a feed prices: an asset on Stellar, by its contract, or one that is not, by its symbol. */
export type Sep40Asset = { stellar: string } | { symbol: string }

/** One price, as a feed gives it. */
export interface Sep40PriceData {
  /** In the feed's base asset (US dollars for the feeds Veil reads), with the feed's decimals. */
  price: bigint
  /** When the price is from, in Unix seconds. */
  timestamp: number
}

/** A price with the number of decimals it is written in. */
export interface Sep40Price extends Sep40PriceData {
  decimals: number
}

/** Where a feed is read. */
export type Sep40Network = { rpcUrl: string; networkPassphrase: string }

/**
 * A simulation needs a source account, but nothing is signed or sent, so it
 * need not exist: this is the account whose key is all zeros. The stellar CLI
 * takes it too, as `--source`, with `--send=no`.
 */
export const SIMULATION_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

/** The most decimals an i128 price can carry and still mean anything. */
const MAX_DECIMALS = 38

/** A feed's key for an asset: SEP-40 `Asset::Stellar(contract)` or `Asset::Other(symbol)`. */
export function sep40AssetKey(asset: Sep40Asset): xdr.ScVal {
  return xdr.ScVal.scvVec(
    'stellar' in asset
      ? [xdr.ScVal.scvSymbol('Stellar'), new Address(asset.stellar).toScVal()]
      : [xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol(asset.symbol)],
  )
}

/** A feed's `Option<PriceData>`, as a price; null for None or anything else. */
export function parseSep40PriceData(retval: xdr.ScVal): Sep40PriceData | null {
  let value: unknown
  try {
    value = scValToNative(retval)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const { price, timestamp } = value as { price?: unknown; timestamp?: unknown }
  if (typeof price !== 'bigint' || price <= 0n) return null
  if (typeof timestamp !== 'bigint') return null
  return { price, timestamp: Number(timestamp) }
}

/** A feed's `decimals()` answer; null when it is not a whole number a price can carry. */
export function parseSep40Decimals(retval: xdr.ScVal): number | null {
  let value: unknown
  try {
    value = scValToNative(retval)
  } catch {
    return null
  }
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_DECIMALS ? value : null
}

/**
 * Simulates one call on a contract, a feed or any other, and gives back what
 * it returned, or null when the simulation did not succeed. It throws only
 * when the RPC cannot be reached at all.
 */
export async function simulateCall(
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  network: Sep40Network,
): Promise<xdr.ScVal | null> {
  const server = new SorobanRpc.Server(network.rpcUrl, rpcOptions(network.rpcUrl))
  const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, '0'), { fee: '100', networkPassphrase: network.networkPassphrase })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(30)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (!SorobanRpc.Api.isSimulationSuccess(sim) || !sim.result) return null
  return sim.result.retval
}

/**
 * A feed's latest price for an asset (`lastprice`). Null when it has none, or
 * the call failed; throws only when the RPC cannot be reached.
 */
export async function readSep40LastPrice(feed: string, asset: Sep40Asset, network: Sep40Network): Promise<Sep40PriceData | null> {
  const retval = await simulateCall(feed, 'lastprice', [sep40AssetKey(asset)], network)
  return retval ? parseSep40PriceData(retval) : null
}

/** The decimals of every price a feed gives (`decimals`), or null when it did not say. */
export async function readSep40Decimals(feed: string, network: Sep40Network): Promise<number | null> {
  const retval = await simulateCall(feed, 'decimals', [], network)
  return retval ? parseSep40Decimals(retval) : null
}

/**
 * A feed's latest price for an asset, with the decimals it is written in. The
 * decimals are asked for unless `known` gives them: SEP-40 decimals never
 * change. Null when the feed has no price, or did not say its decimals.
 */
export async function readSep40Price(
  feed: string,
  asset: Sep40Asset,
  network: Sep40Network,
  known: { decimals?: number } = {},
): Promise<Sep40Price | null> {
  const [data, decimals] = await Promise.all([
    readSep40LastPrice(feed, asset, network),
    known.decimals ?? readSep40Decimals(feed, network),
  ])
  if (!data || decimals === null) return null
  return { ...data, decimals }
}

/** A price moved to `decimals` decimals, rounded down when that drops digits. */
export function rescalePrice(price: Sep40Price, decimals: number): bigint {
  return decimals >= price.decimals
    ? price.price * 10n ** BigInt(decimals - price.decimals)
    : price.price / 10n ** BigInt(price.decimals - decimals)
}

/**
 * How far `price` is from `reference`, in basis points of the reference:
 * 26000 when it is 3.6 times it, -500 when it is 5% below, rounded towards
 * zero. The two may have different decimals; the reference must be above zero.
 */
export function priceGapBps(price: Sep40Price, reference: Sep40Price): bigint {
  const decimals = Math.max(price.decimals, reference.decimals)
  const a = rescalePrice(price, decimals)
  const b = rescalePrice(reference, decimals)
  if (b <= 0n) throw new RangeError('A price gap needs a reference price above zero.')
  return ((a - b) * 10_000n) / b
}

/** A price for people, to `digits` decimals, rounded half up: 4200000 with 7 decimals → "0.4200". */
export function formatSep40Price(price: Sep40Price, digits = 4): string {
  const scaled =
    digits >= price.decimals
      ? price.price * 10n ** BigInt(digits - price.decimals)
      : (price.price + 5n * 10n ** BigInt(price.decimals - digits - 1)) / 10n ** BigInt(price.decimals - digits)
  const unit = 10n ** BigInt(digits)
  const whole = scaled / unit
  const frac = (scaled % unit).toString().padStart(digits, '0')
  return digits > 0 ? `${whole}.${frac}` : `${whole}`
}
