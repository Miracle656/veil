// Copied from frontend/wallet/lib/pools/amounts.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What goes into a liquidity pool and what comes out of it, in smallest units,
 * worked out as the network does it (CAP-38), and the words for the figures.
 *
 * A deposit names the most to take of each token and the lowest and highest
 * price to take them at. The network gives as many shares as the scarcer of
 * the two pays for, takes what those shares cost, and refuses when the first
 * token's amount divided by the second's is outside those prices.
 */
import type { Pool } from './list'
import { CURRENCIES, type CurrencyCode } from '../currency'
import { formatUnits } from '../yield/units'

/** The two tokens' amounts, in the pool's own order. */
export interface Pair {
  a: bigint
  b: bigint
}

/** How far the pool's price may move before a deposit is refused, either way: 0.5%. */
export const PRICE_MOVES_BPS = 50n
/** The least a withdrawal pays out, of what was shown: 99.5%. */
const LEAST_OUT_BPS = 10_000n - PRICE_MOVES_BPS

const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d
const least = (one: bigint, other: bigint) => (one < other ? one : other)

/** An amount that follows from another, rounded up to 4 decimals from 1 up. The network takes only what the shares cost. */
const ROUND_TO = 1_000n
const tidy = (units: bigint) => (units >= 10_000_000n ? ceilDiv(units, ROUND_TO) * ROUND_TO : units)

/**
 * Both amounts, when `units` of one side was typed. When `have` of the other
 * is enough, the rounding never asks for more than that.
 */
export function pairFor(pool: Pool, side: 'a' | 'b', units: bigint, have?: Pair): Pair {
  const other = side === 'a' ? 'b' : 'a'
  const follows = units * pool[other].reserve
  const rounded = tidy(ceilDiv(follows, pool[side].reserve))
  const enough = have !== undefined && follows / pool[side].reserve <= have[other]
  const matching = enough ? least(rounded, have[other]) : rounded
  return side === 'a' ? { a: units, b: matching } : { a: matching, b: units }
}

/** The most that can go in when there is `have` of each: all of the scarcer one. Null when that is nothing. */
export function mostIn(pool: Pool, have: Pair): Pair | null {
  if (have.a <= 0n || have.b <= 0n) return null
  const b = (have.a * pool.b.reserve) / pool.a.reserve
  const pair = b <= have.b ? { a: have.a, b } : { a: (have.b * pool.a.reserve) / pool.b.reserve, b: have.b }
  return pair.a > 0n && pair.b > 0n ? pair : null
}

export interface PutInOutcome extends Pair {
  shares: bigint
}

/** What the network does with a deposit of at most `most`: the shares it gives and what it takes for them. */
export function putInOutcome(pool: Pool, most: Pair): PutInOutcome {
  const { a, b, totalShares } = pool
  const shares = least((totalShares * most.a) / a.reserve, (totalShares * most.b) / b.reserve)
  return { shares, a: ceilDiv(shares * a.reserve, totalShares), b: ceilDiv(shares * b.reserve, totalShares) }
}

/** The lowest and highest price to take a deposit at: the first token's amount divided by the second's. */
export function priceLimits(pool: Pool): { min: number; max: number } {
  const price = Number(pool.a.reserve) / Number(pool.b.reserve)
  const move = Number(PRICE_MOVES_BPS) / 10_000
  return { min: price * (1 - move), max: price * (1 + move) }
}

/** The network's own rule for a deposit: something of both, at a price within the limits. */
export function withinLimits({ a, b }: Pair, { min, max }: { min: number; max: number }): boolean {
  if (a <= 0n || b <= 0n) return false
  const price = Number(a) / Number(b)
  return price >= min && price <= max
}

/** What `shares` give back of each token. The network rounds down. */
export const takeOutOutcome = (pool: Pool, shares: bigint): Pair => ({
  a: (shares * pool.a.reserve) / pool.totalShares,
  b: (shares * pool.b.reserve) / pool.totalShares,
})

/** The least to accept of each when taking out. */
export const leastOut = ({ a, b }: Pair): Pair => ({ a: (a * LEAST_OUT_BPS) / 10_000n, b: (b * LEAST_OUT_BPS) / 10_000n })

/** The shares for a part of them typed in percent ("50", "12.5"); null when it is not more than 0 and at most 100. */
export function partOf(shares: bigint, typed: string): bigint | null {
  const match = /^(\d{1,3})(?:\.(\d{0,4}))?$/.exec(typed.trim())
  if (!match) return null
  const hundredths = BigInt(match[1]) * 10_000n + BigInt((match[2] ?? '').padEnd(4, '0'))
  if (hundredths <= 0n || hundredths > 1_000_000n) return null
  // All of it is every share, with nothing lost to rounding.
  return hundredths === 1_000_000n ? shares : (shares * hundredths) / 1_000_000n
}

/** Whether the pool's price moved more between two reads of it than a transaction allows. */
export function priceMoved(before: Pool, now: Pool): boolean {
  const { min, max } = priceLimits(before)
  return !withinLimits({ a: now.a.reserve, b: now.b.reserve }, { min, max })
}

// ── In words ───────────────────────────────────────────────────────────────

/** An amount to read, never more than it is: 2 decimals from 1 up, more below it. */
export function showAmount(units: bigint): string {
  if (units <= 0n) return '0'
  const whole = units / 10_000_000n
  const digits = (units % 10_000_000n).toString().padStart(7, '0')
  if (whole > 0n) return `${whole.toLocaleString('en-US')}.${digits.slice(0, 2)}`
  // Below 1, down to its second figure that is not a zero, and at least 2 decimals.
  const first = digits.search(/[1-9]/)
  return `0.${digits.slice(0, Math.max(2, first + 2)).replace(/^(\d\d+?)0+$/, '$1')}`
}

/** A pool's price to read: 5 figures of it. */
export const showPrice = (price: number): string =>
  price >= 1_000 ? price.toLocaleString('en-US', { maximumFractionDigits: 0 }) : price.toLocaleString('en-US', { maximumSignificantDigits: 4 })

/** Part of a pool, 0 to 1, in percent: small ones keep two figures, since most are. */
export function showShare(part: number): string {
  const percent = part * 100
  if (!Number.isFinite(percent) || percent <= 0) return '0%'
  if (percent < 0.0001) return 'less than 0.0001%'
  return `${percent >= 1 ? percent.toFixed(2) : percent.toLocaleString('en-US', { maximumSignificantDigits: 2, maximumFractionDigits: 20 })}%`
}

/** A large sum in the person's currency, short: "$1.46M". */
export function showLargeFiat(usd: number, code: CurrencyCode, rate: number): string {
  const { symbol } = CURRENCIES[code]
  const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 }).format(usd * rate)
  return `${symbol}${/[A-Za-z]$/.test(symbol) ? ' ' : ''}${short}`
}

/** "40 XLM and 4.4578 USDC", exactly as it will be sent. */
export const exactly = (pool: Pool, { a, b }: Pair): string =>
  `${formatUnits(a)} ${pool.a.token.name} and ${formatUnits(b)} ${pool.b.token.name}`
