// Copied from frontend/wallet/lib/yield/ready.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What the spending account needs before money moves on mainnet, besides the
 * USDC: XLM for the network fees above what the network keeps locked, and a
 * trustline, so it can hold USDC at all.
 *
 * lib/yield/move.ts asks before the passkey, so nobody approves something the
 * network would refuse.
 */
import { Horizon, TransactionBuilder, type Keypair } from '@stellar/stellar-sdk'

import { horizonErrorMessage, loadPayingAccount } from '../horizonError'
import type { VeilNetwork } from '../network'
import { TRUSTLINE_RESERVE_COST_XLM } from '../reserves'
import { isTestnet, mostItCosts } from '@veil/testnet-fees'
import { buildChangeTrustTx, hasTrustline, type HorizonBalanceLike } from '../trustlines'
import { placesOn } from './places'
import { formatUnits } from './units'
import type { SpendingFunds } from './spending'

/** What a trustline locks, in stroops: 0.5 XLM. */
const TRUSTLINE_LOCKS = BigInt(Math.round(TRUSTLINE_RESERVE_COST_XLM * 10_000_000))

/**
 * A fee to count on when a withdrawal cannot be simulated yet, because the
 * account cannot hold USDC: 0.1 XLM. One cost about 0.066 XLM at most on
 * 22 December 2026.
 */
const FEE_TO_COUNT_ON = 1_000_000n

/** What an account that cannot hold USDC yet needs free to take some out, in stroops: 0.7 XLM. */
export const XLM_TO_HOLD_USDC = TRUSTLINE_LOCKS + 2n * FEE_TO_COUNT_ON

/** The most a built transaction can cost, in stroops: its simulated fee and its inclusion bid. */
export const feeOf = (built: string, net: VeilNetwork): bigint => {
  const tx = TransactionBuilder.fromXDR(built, net.networkPassphrase)
  return BigInt(isTestnet(net.networkPassphrase) && !('innerTransaction' in tx) ? mostItCosts(tx) : tx.fee)
}

const has = (funds: SpendingFunds) => `Your spending account has ${formatUnits(funds.xlm)} free.`

/** Throws when the account is known to have less than `needed` stroops free. `why` says what for. */
export function requireXlm(funds: SpendingFunds, needed: bigint, why: string): void {
  if (funds.xlm < needed) throw new Error(`This needs ${formatUnits(needed)} XLM free${why} ${has(funds)}`)
}

/** Throws when the account is known to lack the XLM to be let hold USDC and then receive it. */
export function requireXlmForTrustline(funds: SpendingFunds): void {
  requireXlm(
    funds,
    XLM_TO_HOLD_USDC,
    `: ${formatUnits(TRUSTLINE_LOCKS)} locked so it can hold USDC, and the rest for network fees.`,
  )
}

/**
 * Lets the spending account hold USDC, and gives the transaction's hash, or
 * null when it already could. Its key signs; the caller has asked for the passkey.
 */
export async function letHoldUsdc(payer: Keypair, net: VeilNetwork): Promise<string | null> {
  const { asset } = placesOn(net.name)
  const horizon = new Horizon.Server(net.horizonUrl)
  const account = await loadPayingAccount(() => horizon.loadAccount(payer.publicKey()))
  if (hasTrustline(account.balances as unknown as HorizonBalanceLike[], asset.code, asset.issuer)) return null
  const trust = buildChangeTrustTx({ account, networkPassphrase: net.networkPassphrase, code: asset.code, issuer: asset.issuer })
  trust.sign(payer)
  try {
    return (await horizon.submitTransaction(trust)).hash
  } catch (err) {
    throw new Error(
      horizonErrorMessage(err) ?? 'Could not let your spending account hold USDC just now, so nothing was taken out. Try again in a moment.',
    )
  }
}
