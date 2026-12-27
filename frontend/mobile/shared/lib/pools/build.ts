// Copied from frontend/wallet/lib/pools/build.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The two transactions of the pools screen (`/pools`), as they are signed:
 * money into one of Stellar's own liquidity pools, and out of it. No contract
 * takes part, only the network's own operations. Each is given back without its
 * deadline, which lib/pools/send.ts sets last, by the network's clock.
 */
import { Operation, TransactionBuilder, type Account } from '@stellar/stellar-sdk'

import { formatUnits } from '../yield/units'
import type { PoolAccount } from './account'
import { leastOut, priceLimits, takeOutOutcome, type Pair } from './amounts'
import { assetOf, shareAssetOf, type Pool } from './list'

interface From {
  /** The spending account, with its sequence number read just now. */
  source: Account
  networkPassphrase: string
  /** The most to pay for each operation, in stroops. */
  bid: string
}

/** A price as the network's fraction is made from it: 7 decimals, and more for a very small one. */
const priceText = (price: number) => price.toFixed(price < 0.01 ? 14 : 7)

const begin = ({ source, networkPassphrase, bid }: From) => new TransactionBuilder(source, { fee: bid, networkPassphrase })

/**
 * Puts at most `most` into the pool, at a price within 0.5% of the one `pool`
 * shows: the first token's amount divided by the second's, which is how the
 * network checks it. Lets the account hold whatever it cannot hold yet first,
 * the pool's shares last.
 */
export function buildPutIn(from: From, pool: Pool, most: Pair, account: Pick<PoolAccount, 'tokens' | 'lines'>): TransactionBuilder {
  const tx = begin(from)
  for (const { token } of [pool.a, pool.b]) {
    if (token.issuer !== null && !(token.key in account.tokens)) tx.addOperation(Operation.changeTrust({ asset: assetOf(token) }))
  }
  if (!account.lines.includes(pool.id)) {
    tx.addOperation(Operation.changeTrust({ asset: shareAssetOf(pool.a.token, pool.b.token) }))
  }
  const { min, max } = priceLimits(pool)
  tx.addOperation(
    Operation.liquidityPoolDeposit({
      liquidityPoolId: pool.id,
      maxAmountA: formatUnits(most.a),
      maxAmountB: formatUnits(most.b),
      minPrice: priceText(min),
      maxPrice: priceText(max),
    }),
  )
  return tx
}

/**
 * Takes `shares` out of the pool, for at least 99.5% of what they give back at the price `pool` shows. When these are
 * the last ones it `closes` the account's line for the pool with them, and the network frees the XLM it locks for it.
 */
export function buildTakeOut(from: From, pool: Pool, shares: bigint, closes: boolean): TransactionBuilder {
  const atLeast = leastOut(takeOutOutcome(pool, shares))
  const tx = begin(from).addOperation(
    Operation.liquidityPoolWithdraw({
      liquidityPoolId: pool.id,
      amount: formatUnits(shares),
      minAmountA: formatUnits(atLeast.a),
      minAmountB: formatUnits(atLeast.b),
    }),
  )
  if (closes) tx.addOperation(Operation.changeTrust({ asset: shareAssetOf(pool.a.token, pool.b.token), limit: '0' }))
  return tx
}
