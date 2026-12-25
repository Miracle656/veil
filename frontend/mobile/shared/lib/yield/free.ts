// Copied from frontend/wallet/lib/yield/free.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What a Blend pool can pay out now, and what of a position can therefore be
 * taken out. A pool pays only from what it has not lent out, so when much of it
 * is lent, a large withdrawal waits until borrowers repay or others lend more.
 */
import { tokenBalance } from './units'

const SCALAR_7 = 10_000_000n

/**
 * The most one withdrawal can take from a pool with `supplied` in it and
 * `borrowed` lent out. Blend's contract refuses a withdrawal that leaves its
 * utilization, rounded up to 7 decimals, at 100% (`require_utilization_below_100`
 * in pool/src/pool/reserve.rs), so slightly more than what is lent has to stay.
 */
export function payableFrom(supplied: bigint, borrowed: bigint): bigint {
  if (borrowed <= 0n) return supplied > 0n ? supplied : 0n
  const most = SCALAR_7 - 1n
  const stays = (borrowed * SCALAR_7 + most - 1n) / most
  return supplied > stays ? supplied - stays : 0n
}

/** What a pool can pay out of an asset now: payableFrom its totals, and never more than its contract holds, when that can be read. */
export async function freeInPool(
  poolId: string,
  asset: string,
  reserve: { totalSupply: () => bigint; totalLiabilities: () => bigint },
): Promise<bigint> {
  const payable = payableFrom(reserve.totalSupply(), reserve.totalLiabilities())
  const holds = await tokenBalance(asset, poolId)
  return holds !== null && holds < payable ? holds : payable
}

export interface TakeOutPlan {
  /** What comes out, in the asset's smallest units: 0 when the pool has nothing free. */
  amount: bigint
  /** Whether that is the whole position. */
  all: boolean
}

/**
 * What of a position worth `value` can come out of a place with `free` to pay:
 * all of it, or else what there is less a thousandth, since others may take
 * some before the transaction lands.
 */
export function takeOutPlan(value: bigint, free: bigint): TakeOutPlan {
  if (free >= value) return { amount: value, all: true }
  return { amount: free > 0n ? free - (free + 999n) / 1_000n : 0n, all: false }
}
