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

/** A guard price as dollars for people, to `digits` decimals: 107004096129339n → "1.0700". */
export function formatGuardPrice(price: bigint, digits = 4): string {
  const scale = 10n ** BigInt(GUARD_DECIMALS - digits)
  const rounded = (price + scale / 2n) / scale
  const whole = rounded / 10n ** BigInt(digits)
  const frac = (rounded % 10n ** BigInt(digits)).toString().padStart(digits, '0')
  return digits > 0 ? `${whole}.${frac}` : `${whole}`
}
