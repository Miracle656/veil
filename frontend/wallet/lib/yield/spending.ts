/**
 * What the spending account holds for the yield screen (`/yield`): the USDC it
 * puts into the places, Circle's on mainnet and Blend's test USDC on testnet,
 * and the XLM that pays the network fees. One Horizon read by address, so no
 * key is needed.
 */
import { Horizon } from '@stellar/stellar-sdk'

import { isHorizonNotFound } from '../horizonError'
import { getNetwork } from '../network'
import { spendableNativeXlm } from '../reserves'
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

/** What Horizon's answer for an account says it holds. The asset is matched by its issuer, never by its code alone. */
export function spendingFundsOf(
  account: { balances?: HorizonBalanceLike[]; subentry_count?: number },
  asset: YieldAsset = placesOn().asset,
): SpendingFunds {
  const line = (account.balances ?? []).find((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer)
  return {
    canHold: line !== undefined,
    usdc: line ? balanceUnits(line.balance) : 0n,
    xlm: balanceUnits(spendableNativeXlm(account)),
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
    return spendingFundsOf({
      balances: account.balances as unknown as HorizonBalanceLike[],
      subentry_count: account.subentry_count,
    })
  } catch (err) {
    if (isHorizonNotFound(err)) return null
    throw err
  }
}
