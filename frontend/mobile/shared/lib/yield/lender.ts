// Copied from frontend/wallet/lib/yield/lender.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * How much of Blend's Fixed v2.1 one lender holds. A single contract had about
 * 93% of the USDC in it on 22 December 2026, so when it takes its money out,
 * others may have to wait for borrowers to pay back. Its share is read each
 * time the pool is, and said before money goes in (lib/yield/lend.ts).
 */
import type { Pool, Reserve } from '@blend-capital/blend-sdk'

import { BLEND_FIXED_V21, LARGE_LENDER_V21 } from './mainnet'

/** The share of a reserve the large lender holds now, 0.93 for 93%. Null for another pool, or when it cannot be read. */
export async function largeLenderShare(pool: Pick<Pool, 'loadUser'>, poolId: string, reserve: Reserve): Promise<number | null> {
  if (poolId !== BLEND_FIXED_V21.id) return null
  try {
    const lender = await pool.loadUser(LARGE_LENDER_V21)
    const share = Number(lender.getSupply(reserve) + lender.getCollateral(reserve)) / Number(reserve.totalSupply())
    return Number.isFinite(share) && share >= 0 ? Math.min(share, 1) : null
  } catch (err) {
    console.warn('[yield] could not read how much one lender holds:', err)
    return null
  }
}
