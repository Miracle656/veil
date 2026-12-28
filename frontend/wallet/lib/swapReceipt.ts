/**
 * What a swap really gave and what it cost, read from the ledger once it went
 * through, for the receipt (app/swap/page.tsx). The check before it shows a
 * price; this is what came of it. It is only shown: nothing is decided by it,
 * and a swap whose receipt cannot be read is done all the same.
 */
import { VEIL_FEE_ACCOUNT } from './platformFee'
import type { SwapAsset } from './swapAssets'
import { within } from './timeLimit'
import { parseUnits } from './yield/units'

/** All in smallest units. */
export interface SwapReceipt {
  got: bigint
  /** What the network took, or null when the ledger did not say. */
  networkFee: bigint | null
  /** Veil's own fee, 0 when there was none. */
  veilFee: bigint
}

interface Paid {
  to?: string
  amount?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
}

/** The fields of a Horizon operation that this reads. */
interface Operation extends Paid {
  type?: string
  /** What a contract moved, one entry for each transfer. */
  asset_balance_changes?: Paid[]
  transaction?: { fee_charged?: string }
}

const isOf = (paid: Paid, coin: SwapAsset) =>
  coin.issuer ? paid.asset_code === coin.code && paid.asset_issuer === coin.issuer : paid.asset_type === 'native'

/** Horizon's operations of one transaction as a receipt. Null when they paid none of `coin` to `account`. */
export function receiptOf(body: unknown, account: string, coin: SwapAsset): SwapReceipt | null {
  const records = (body as { _embedded?: { records?: unknown } } | null)?._embedded?.records
  if (!Array.isArray(records)) return null
  let [got, veilFee] = [0n, 0n]
  let networkFee: bigint | null = null
  for (const operation of records as Operation[]) {
    const fee = operation.transaction?.fee_charged
    if (fee && /^\d+$/.test(fee)) networkFee = BigInt(fee)
    const through = operation.type?.startsWith('path_payment') ? [operation] : operation.asset_balance_changes ?? []
    for (const paid of through) if (paid.to === account && isOf(paid, coin)) got += parseUnits(paid.amount ?? '') ?? 0n
    if (operation.type === 'payment' && operation.to === VEIL_FEE_ACCOUNT && operation.asset_type === 'native') veilFee += parseUnits(operation.amount ?? '') ?? 0n
  }
  return got > 0n ? { got, networkFee, veilFee } : null
}

/** Horizon can be some seconds behind the node that said that it went through, so it is asked more than once. */
export async function readSwapReceipt({ horizonUrl, hash, account, coin, wait = 1_500 }: {
  horizonUrl: string
  hash: string
  account: string
  coin: SwapAsset
  wait?: number
}): Promise<SwapReceipt | null> {
  for (let asked = 0; asked < 5; asked++) {
    if (asked > 0) await new Promise((done) => setTimeout(done, wait))
    try {
      const answer = await within(fetch(`${horizonUrl}/transactions/${hash}/operations?limit=200&join=transactions`), 6_000)
      if (answer?.ok) return receiptOf(await answer.json(), account, coin)
    } catch {
      // No answer is asked for again.
    }
  }
  return null
}
