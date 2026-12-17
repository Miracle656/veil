/**
 * Veil's price guard, read from the wallet.
 *
 * The guard (contracts-defi/price-guard, docs/adr/0010-price-guard.md) is a
 * SEP-40 price feed that answers only when independent oracles agree: for
 * each asset it reads Reflector, RedStone and Chainlink and gives their median,
 * or nothing when they disagree or are out of date.
 *
 * Reading it is a simulation: no transaction, no fee and no key. The guard is
 * deployed on testnet only.
 */
import { Account, Address, Contract, TransactionBuilder, rpc as SorobanRpc, scValToNative, xdr } from '@stellar/stellar-sdk'

/**
 * The guard on testnet, from contracts-defi/deployments.json: the instance
 * deployed from the attested (SEP-55) build on 17 December 2026.
 */
export const TESTNET_PRICE_GUARD = 'CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD'
/** Every guard price is in US dollars with this many decimals. SEP-40 decimals never change. */
export const GUARD_DECIMALS = 14

/**
 * A simulation needs a source account, but nothing is signed or sent, so it
 * need not exist: this is the account whose key is all zeros.
 */
const SIMULATION_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

export interface GuardPrice {
  /** US dollars, with GUARD_DECIMALS decimals. */
  price: bigint
  /** The start of the guard's current five-minute period, in Unix seconds. */
  timestamp: number
}

/** The guard's key for a Stellar asset: SEP-40 `Asset::Stellar(contract)`. */
export function stellarAssetKey(contractId: string): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), new Address(contractId).toScVal()])
}

/** The guard's `Option<PriceData>`, as a price; null for None or anything else. */
export function parseGuardPrice(retval: xdr.ScVal): GuardPrice | null {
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

/**
 * The guarded US-dollar price of a Stellar asset, by its contract id. Null
 * when the guard has no agreed price for it right now: it does not know the
 * asset, too few of its oracles are up to date, or they disagree.
 */
export async function readGuardPrice(
  assetContract: string,
  network: { rpcUrl: string; networkPassphrase: string; guard?: string },
): Promise<GuardPrice | null> {
  const server = new SorobanRpc.Server(network.rpcUrl)
  const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, '0'), { fee: '100', networkPassphrase: network.networkPassphrase })
    .addOperation(new Contract(network.guard ?? TESTNET_PRICE_GUARD).call('lastprice', stellarAssetKey(assetContract)))
    .setTimeout(30)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (!SorobanRpc.Api.isSimulationSuccess(sim) || !sim.result) return null
  return parseGuardPrice(sim.result.retval)
}

/** What one of the guard's sources said, as `inspect` reports it. */
export type ReadingState = 'Fresh' | 'Outlier' | 'Stale' | 'Missing'

export interface GuardReading {
  /** The source's name, from the guard's configuration order. */
  source: string
  state: ReadingState
  /** US dollars with GUARD_DECIMALS decimals; null when the source gave nothing. */
  price: bigint | null
  /** When the reading is from, in Unix seconds; null when the source gave nothing. */
  time: number | null
}

export type GuardVerdict = 'Accepted' | 'TooFewFreshFeeds' | 'FeedsDisagree' | 'UnknownAsset'

/** The guard's answer for an asset with its working shown: what each source said, and the decision. */
export interface GuardInspection {
  verdict: GuardVerdict
  /** The agreed price, or null when the guard has none. */
  price: bigint | null
  timestamp: number
  readings: GuardReading[]
}

/**
 * The testnet guard's sources for XLM, in its configuration order, and how far
 * they may stray from their median, in basis points
 * (contracts-defi/scripts/testnet-feeds.json).
 */
export const TESTNET_XLM_SOURCES = ['Reflector', 'RedStone', 'Chainlink'] as const
export const TESTNET_XLM_TOLERANCE_BPS = 150

const VERDICTS: readonly string[] = ['Accepted', 'TooFewFreshFeeds', 'FeedsDisagree', 'UnknownAsset']
const STATES: readonly string[] = ['Fresh', 'Outlier', 'Stale', 'Missing']

/** The guard's `inspect` answer. Throws when it is not the shape the guard gives. */
export function parseInspection(retval: xdr.ScVal, sources: readonly string[]): GuardInspection {
  const bad = (what: string) => new Error(`The price guard answered in an unexpected shape (${what}).`)
  const value = scValToNative(retval) as Record<string, unknown> | null
  if (!value || typeof value !== 'object') throw bad('inspection')
  // A unit enum variant arrives as a one-element list: ['Accepted'].
  const verdict = Array.isArray(value.verdict) ? value.verdict[0] : value.verdict
  if (typeof verdict !== 'string' || !VERDICTS.includes(verdict)) throw bad('verdict')
  if (typeof value.timestamp !== 'bigint') throw bad('timestamp')
  if (!Array.isArray(value.readings)) throw bad('readings')
  const readings = value.readings.map((raw, i): GuardReading => {
    // Fresh(price, time), Outlier(…), Stale(…), or Missing.
    const parts: unknown[] = Array.isArray(raw) ? raw : [raw]
    const state = parts[0]
    if (typeof state !== 'string' || !STATES.includes(state)) throw bad('reading')
    return {
      source: sources[i] ?? `Source ${i + 1}`,
      state: state as ReadingState,
      price: typeof parts[1] === 'bigint' ? parts[1] : null,
      time: typeof parts[2] === 'bigint' ? Number(parts[2]) : null,
    }
  })
  return {
    verdict: verdict as GuardVerdict,
    price: typeof value.price === 'bigint' && value.price > 0n ? value.price : null,
    timestamp: Number(value.timestamp),
    readings,
  }
}

/**
 * The guard's working for a Stellar asset: each source's reading and the
 * decision. A simulation, like readGuardPrice. `sources` names the readings, in
 * the guard's configuration order for that asset.
 */
export async function readGuardInspection(
  assetContract: string,
  sources: readonly string[],
  network: { rpcUrl: string; networkPassphrase: string; guard?: string },
): Promise<GuardInspection> {
  const server = new SorobanRpc.Server(network.rpcUrl)
  const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, '0'), { fee: '100', networkPassphrase: network.networkPassphrase })
    .addOperation(new Contract(network.guard ?? TESTNET_PRICE_GUARD).call('inspect', stellarAssetKey(assetContract)))
    .setTimeout(30)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (!SorobanRpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error('The price guard did not answer.')
  return parseInspection(sim.result.retval, sources)
}

/** A guard price as dollars for people, to `digits` decimals: 107004096129339n → "1.0700". */
export function formatGuardPrice(price: bigint, digits = 4): string {
  const scale = 10n ** BigInt(GUARD_DECIMALS - digits)
  const rounded = (price + scale / 2n) / scale
  const whole = rounded / 10n ** BigInt(digits)
  const frac = (rounded % 10n ** BigInt(digits)).toString().padStart(digits, '0')
  return digits > 0 ? `${whole}.${frac}` : `${whole}`
}
