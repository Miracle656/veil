// Copied from frontend/wallet/lib/exchangeFee.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The fee of Stellar's own exchange. A swap there is one transaction with two payments in it:
 * nearly the whole sum is swapped, and the rest of it, 0.1% or 0.25%, goes to whoever found the
 * price. Together they are what was given for what came.
 *
 * The fee is known by what it is, and not by an address, which can change: a payment in the
 * transaction of a swap of the person's own, from the same account, in the same coin, to somebody
 * else, and a small part of the whole. Everything more than that is a payment like any other, and
 * is shown as one, so that no money leaves without a word.
 */
import { VEIL_FEE_ACCOUNT } from './platformFee'

/** A payment as Horizon tells it. `source_…` is what left, when that was another coin than what arrived. */
export interface PaymentOperation {
  type: string
  transaction_hash?: string
  from?: string
  to?: string
  amount?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  source_amount?: string
  source_asset_type?: string
  source_asset_code?: string
  source_asset_issuer?: string
  /** Who gave what came, when a contract made the swap (lib/whatMoved.ts). */
  through?: string
}

const UNIT = 10_000_000n
/** The most that is a fee, in hundredths of a percent of all that was given. */
const MOST_BPS = 50n

/** "152.2778529" in smallest units, and back. */
export const unitsOf = (sum = '0'): bigint => {
  const [whole, part = ''] = sum.split('.')
  return BigInt(whole) * UNIT + BigInt(part.padEnd(7, '0'))
}
export const sumOf = (units: bigint): string => `${units / UNIT}.${(units % UNIT).toString().padStart(7, '0')}`

const nameOf = (type?: string, code?: string, issuer?: string) => (type === 'native' ? 'native' : `${code}:${issuer}`)
/** The coin that arrived, by its issuer too: "native", or "CODE:ISSUER". */
export const coinOf = (op: PaymentOperation): string => nameOf(op.asset_type, op.asset_code, op.asset_issuer)

/** Money that a person paid by way of another coin and that came back to them. Any other such payment has somebody else at one of its ends. */
export const isOwnSwap = ({ type, from, to }: PaymentOperation, mine: ReadonlySet<string>): boolean =>
  type.startsWith('path_payment') && !!from && mine.has(from) && !!to && mine.has(to)

/** Whether a payment beside a swap of `swapped` is small enough to be the exchange's fee, and is not Veil's own. */
export const isFeeFor = ({ to, amount }: Pick<PaymentOperation, 'to' | 'amount'>, swapped?: string): boolean =>
  to !== VEIL_FEE_ACCOUNT && unitsOf(amount) * 10_000n <= (unitsOf(swapped) + unitsOf(amount)) * MOST_BPS

/** All that a swap took, with the fee beside it. */
export const givenFor = (swap: PaymentOperation, fee?: PaymentOperation): string => (fee ? sumOf(unitsOf(swap.source_amount) + unitsOf(fee.amount)) : (swap.source_amount ?? '0'))

/** The fee of each swap that has one. `operations` are in the order of the ledger, and one that belongs to a swap is not told besides. */
export function exchangeFees<T extends PaymentOperation>(operations: readonly T[], mine: ReadonlySet<string>): Map<T, T> {
  const fees = new Map<T, T>()
  const taken = new Set<T>()
  operations.forEach((swap, at) => {
    if (!isOwnSwap(swap, mine)) return
    const coin = nameOf(swap.source_asset_type, swap.source_asset_code, swap.source_asset_issuer)
    const isFee = (one: T) =>
      one.type === 'payment' && one.transaction_hash === swap.transaction_hash && one.from === swap.from && coinOf(one) === coin &&
      !!one.to && !mine.has(one.to) && !taken.has(one) && isFeeFor(one, swap.source_amount)
    // It stands behind its swap. Where more is done in the transaction it can stand before it.
    const fee = operations.slice(at + 1).find(isFee) ?? operations.slice(0, at).reverse().find(isFee)
    if (!fee) return
    fees.set(swap, fee)
    taken.add(fee)
  })
  return fees
}
