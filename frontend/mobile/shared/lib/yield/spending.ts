// Copied from frontend/wallet/lib/yield/spending.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What the spending account holds for the yield screen (`/yield`): the USDC it
 * puts into the places, Circle's on mainnet and Blend's test USDC on testnet,
 * and the XLM that pays the network fees. One Horizon read by address, so no
 * key is needed.
 */
import { Horizon } from '@stellar/stellar-sdk'

import { isHorizonNotFound } from '../horizonError'
import { getNetwork } from '../network'
import type { HorizonBalanceLike } from '../trustlines'
import { placesOn, type YieldAsset } from './places'

export interface SpendingFunds {
  /** It has a trustline to the network's USDC, so it can hold some. */
  canHold: boolean
  /** That USDC, in its smallest units: 0 when it cannot hold any. */
  usdc: bigint
  /** XLM it can spend: its balance less what its reserves lock, in stroops. */
  xlm: bigint
}

/** XLM and both USDCs have 7 decimals. */
const DECIMALS = 7

/** A Horizon balance, "21.9686332", in smallest units: 219686332n. Anything that is not one is 0. */
export function balanceUnits(balance: string | undefined): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec((balance ?? '').trim())
  if (!match) return 0n
  return BigInt(match[1]) * 10n ** BigInt(DECIMALS) + BigInt((match[2] ?? '').padEnd(DECIMALS, '0'))
}

/** What Horizon says of an account, as much of it as matters here. */
export interface HorizonAccount {
  balances?: HorizonBalanceLike[]
  subentry_count?: number
  /** Reserves this account pays for others, and others pay for it. */
  num_sponsoring?: number
  num_sponsored?: number
}

/** What the network locks for each entry it keeps, in stroops: 0.5 XLM. */
const BASE_RESERVE = 5_000_000n

/**
 * The XLM an account can spend, in stroops: its balance less what the network
 * locks, which is two reserves, one for each entry and each it sponsors, less
 * those others sponsor for it.
 */
export function freeXlm({ balances = [], subentry_count = 0, num_sponsoring = 0, num_sponsored = 0 }: HorizonAccount): bigint {
  const native = balances.find((b) => b.asset_type === 'native')
  const entries = BigInt(2 + subentry_count + num_sponsoring - num_sponsored)
  const free = balanceUnits(native?.balance) - entries * BASE_RESERVE - balanceUnits(native?.selling_liabilities)
  return free > 0n ? free : 0n
}

/** What Horizon's answer for an account says it holds. The asset is matched by its issuer, never by its code alone. */
export function spendingFundsOf(account: HorizonAccount, asset: YieldAsset = placesOn().asset): SpendingFunds {
  const line = (account.balances ?? []).find((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer)
  return {
    canHold: line !== undefined,
    usdc: line ? balanceUnits(line.balance) : 0n,
    xlm: freeXlm(account),
  }
}

/**
 * What `address` holds now. Null when the account is not on the network yet:
 * a spending account nothing was ever sent to. Throws when Horizon does not
 * answer.
 */
export async function readSpendingFunds(address: string): Promise<SpendingFunds | null> {
  try {
    const account = await new Horizon.Server(getNetwork().horizonUrl).loadAccount(address)
    return spendingFundsOf(account as unknown as HorizonAccount)
  } catch (err) {
    if (isHorizonNotFound(err)) return null
    throw err
  }
}
