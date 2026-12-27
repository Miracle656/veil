// Copied from frontend/wallet/lib/fees.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { inclusionFee as sdkInclusionFee } from '@veil/sdk'
import { isTestnet, roomFor } from '@veil/testnet-fees'
import { getNetwork } from './network'

/**
 * Inclusion-fee bid (stroops, per operation) for building transactions.
 *
 * Mainnet surge-prices inclusion — the Soroban lane especially — and the
 * 100-stroop BASE_FEE gets rejected outright with txINSUFFICIENT_FEE.
 *
 * The bid itself comes from @veil/sdk: 0.01 XLM on mainnet. It must stay
 * affordable, because an account has to cover its whole bid above its reserve
 * or the network rejects the transaction with tx_insufficient_balance.
 * Testnet keeps the minimum.
 */
export function inclusionFee(): string {
  return sdkInclusionFee(getNetwork())
}

/**
 * The most that is signed for as a network fee with real money, bid and all, in
 * stroops: 0.5 XLM. The dearest call that Veil makes there, a name, asked for 0.12 on
 * 26 December 2026. Taking money out of a pool has ten times the room, so that a dear
 * day does not keep it in there.
 */
const MOST_FEE = 5_000_000n
export const MOST_FEE_OUT = 50_000_000n

/** Throws when `fee`, in stroops, is far above the usual. The test network is dear at times, and has no limit. */
export function checkFee(fee: string | bigint, networkPassphrase: string, most = MOST_FEE): void {
  if (isTestnet(networkPassphrase) || BigInt(fee) <= most) return
  // Rounded up, so that a fee over the limit does not read as the limit itself.
  const asked = Math.ceil(Number(fee) / 100_000) / 100
  throw new Error(`The network asks ${asked} XLM for this just now, far more than usual. Nothing was sent. Try again later.`)
}

/**
 * The XLM that must be free while a contract is called, as for a payment to a C… or
 * a W… address, beyond what the payment itself takes. On testnet a call sets aside
 * far more than it costs (roomFor), and the rest comes back at once. One XLM more is
 * for the call itself and its place in a ledger. On mainnet it is the ordinary fee.
 */
export const freeForCall = (): number => (isTestnet(getNetwork().networkPassphrase) ? roomFor(0) / 10_000_000 + 1 : 0)
