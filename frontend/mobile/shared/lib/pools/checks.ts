// Copied from frontend/wallet/lib/pools/checks.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What stops money going into a liquidity pool, or coming out, each as a
 * sentence. The pools screen (`/pools`) says it as the person types, and
 * lib/pools/send.ts asks again, on fresh figures, before the passkey.
 *
 * Taking money out is never stopped by a price: not one away from the
 * market's, nor one that could not be read.
 */
import type { VeilNetworkName } from '../network'
import { TRUSTLINE_RESERVE_COST_XLM } from '../reserves'
import { formatUnits } from '../yield/units'
import type { PoolAccount } from './account'
import { exactly, priceLimits, putInOutcome, withinLimits, type Pair } from './amounts'
import { awayFromMarket, unverifiedIn, type Pool, type PoolToken, type Prices } from './list'

/** How far a pool's price may be from the market's for money to go in: 2%. */
export const MOST_AWAY = 0.02

/** What the network locks for a line that lets an account hold a token, in stroops: 0.5 XLM. */
const TOKEN_LINE_LOCKS = BigInt(Math.round(TRUSTLINE_RESERVE_COST_XLM * 10_000_000))
/** A line for a pool's shares counts as two entries (CAP-38): 1 XLM. */
const SHARE_LINE_LOCKS = 2n * TOKEN_LINE_LOCKS

/**
 * Why nothing can go into this pool now, whatever the amounts; null when
 * nothing is known against it. A testnet pool follows no market and its tokens
 * have no value, so its price is held against nothing.
 */
export function closedToDeposits(pool: Pool, prices: Prices, network: VeilNetworkName): string | null {
  const unknown = unverifiedIn(pool)
  if (unknown.length > 0) {
    return `Veil has not verified ${unknown.join(' or ')}, so nothing more can be put in here. You can still take out what is yours.`
  }
  if (network === 'testnet') return null
  const away = awayFromMarket(pool, prices)
  if (away === null) {
    return 'The market price could not be read just now, so Veil cannot check this pool’s price against it. Nothing can be put in until it can.'
  }
  if (away > MOST_AWAY) {
    return `This pool’s price is ${(Math.floor(away * 1000) / 10).toLocaleString('en-US')}% away from the market. Part of any money put in now would go to the next trader, so nothing can be put in until the two are close again.`
  }
  return null
}

/** What the account can spend of a token. */
export const has = (account: PoolAccount, token: PoolToken): bigint =>
  token.issuer === null ? account.xlm : (account.tokens[token.key] ?? 0n)

export interface XlmNeeded {
  /** The most this transaction can cost. */
  fee: bigint
  /** What a first deposit locks: a line for the pool's shares, and one for each token the account cannot hold yet. */
  locks: bigint
  /** Both, and one more fee, to take the money out again. */
  beside: bigint
}

/** The XLM a deposit needs besides any that goes into the pool. `bid` is the fee for one operation, in stroops. */
export function xlmForPutIn(pool: Pool, account: PoolAccount, bid: bigint): XlmNeeded {
  const newTokens = [pool.a.token, pool.b.token].filter((token) => token.issuer !== null && !(token.key in account.tokens)).length
  const firstTime = !account.lines.includes(pool.id)
  const fee = bid * BigInt(1 + newTokens + (firstTime ? 1 : 0))
  const locks = TOKEN_LINE_LOCKS * BigInt(newTokens) + (firstTime ? SHARE_LINE_LOCKS : 0n)
  return { fee, locks, beside: fee + locks + bid }
}

/** What the account has to put in: all it can spend of each, less the XLM the deposit itself needs. */
export function toPutIn(pool: Pool, account: PoolAccount, bid: bigint): Pair {
  const { beside } = xlmForPutIn(pool, account, bid)
  const free = (token: PoolToken) => {
    const units = has(account, token) - (token.issuer === null ? beside : 0n)
    return units > 0n ? units : 0n
  }
  return { a: free(pool.a.token), b: free(pool.b.token) }
}

/** Why these amounts cannot go in: not enough of a token, not enough XLM besides, or too little to count. */
export function putInProblem(pool: Pool, most: Pair, account: PoolAccount, bid: bigint): string | null {
  const need = [
    { token: pool.a.token, units: most.a },
    { token: pool.b.token, units: most.b },
  ]
  for (const { token, units } of need) {
    const mine = has(account, token)
    if (units > mine) {
      return mine === 0n
        ? `Your spending account has no ${token.name}. This needs ${formatUnits(units)}.`
        : `Not enough ${token.name}. This needs ${formatUnits(units)}, and your spending account has ${formatUnits(mine)}.`
    }
  }
  const { beside, locks } = xlmForPutIn(pool, account, bid)
  const xlmIn = need.find(({ token }) => token.issuer === null)?.units ?? 0n
  if (account.xlm < xlmIn + beside) {
    const why = locks > 0n ? `${formatUnits(locks)} that the network locks, and the network fees` : 'the network fees'
    return `Not enough XLM. ${xlmIn > 0n ? 'Besides what goes in, this' : 'This'} needs ${formatUnits(beside)} XLM free: ${why}. Your spending account has ${formatUnits(account.xlm - xlmIn)} ${xlmIn > 0n ? 'left for it' : 'free'}.`
  }
  if (!withinLimits(putInOutcome(pool, most), priceLimits(pool))) return `${exactly(pool, most)} is too little for this pool to count.`
  return null
}

/** Why these shares cannot be taken out: more than there are, too few to count, or no XLM for the fee. */
export function takeOutProblem(shares: bigint, out: Pair, account: PoolAccount, poolId: string, bid: bigint): string | null {
  const mine = account.shares[poolId] ?? 0n
  if (mine === 0n) return 'You have nothing in this pool.'
  if (shares > mine) return 'That is more than you have in this pool.'
  if (shares <= 0n || out.a <= 0n || out.b <= 0n) return 'That is too little to take out.'
  if (account.xlm < bid) {
    return `Taking it out needs ${formatUnits(bid)} XLM free for the network fee, and your spending account has ${formatUnits(account.xlm)}. Send it some XLM first.`
  }
  return null
}
