// Copied from frontend/wallet/lib/pools/list.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Which of Stellar's own liquidity pools the pools screen (`/pools`) shows.
 *
 * Anybody can make a pool of any two tokens, and most of what a plain listing
 * gives back is copies of well known names. So Veil never asks for a listing:
 * it works out the id of the pool for each pair of tokens it verifies on the
 * network (lib/assets.ts) and reads those. A pool's id follows from its two
 * tokens and its fee, so there is one for each pair.
 *
 * A pool somebody is already in is read too, whatever its tokens, so that they
 * can take their money out.
 */
import { Asset, LiquidityPoolAsset, LiquidityPoolFeeV18, getLiquidityPoolId } from '@stellar/stellar-sdk'

import { ASSET_REGISTRY, BLEND_TEST_USDC_ASSET, formatAssetLabel, getAssetIssuer } from '../assets'
import { fetchPrice } from '../fetchPrice'
import {
  fetchHorizonLiquidityPool,
  parsePoolReserveAsset,
  shortIssuer,
  type HorizonBalanceEntry,
  type HorizonLiquidityPoolRecord,
  type PoolFetchResult,
} from '../lpPositions'
import type { VeilNetwork, VeilNetworkName } from '../network'
import { TRUSTLINE_RESERVE_COST_XLM } from '../reserves'
import { within } from '../timeLimit'
import { balanceUnits } from '../yield/spending'

export interface PoolToken {
  /** "XLM", or "CODE:ISSUER": what prices and balances are kept by. */
  key: string
  code: string
  /** Null for XLM. */
  issuer: string | null
  /** What the screen calls it. One Veil does not verify never goes by its code alone where it is judged. */
  name: string
  /** Its issuer, not only its code, is one Veil verifies on this network. */
  verified: boolean
}

export interface PoolSide {
  token: PoolToken
  /** What the pool holds of it, in smallest units. */
  reserve: bigint
}

export interface Pool {
  id: string
  /** 30 is 0.30%. */
  feeBp: number
  totalShares: bigint
  /** The network's own order: a deposit's prices are the first token's amount divided by the second's. */
  a: PoolSide
  b: PoolSide
}

/** US dollars for one of each token, by its key. Null or absent when it could not be read. */
export type Prices = Readonly<Record<string, number | null | undefined>>

/** The least a mainnet pool must hold to be listed, in US dollars. A smaller one's price moves with every swap. */
export const LEAST_IN_POOL_USD = 1_000

const keyOf = (code: string, issuer: string | null) => (issuer ? `${code}:${issuer}` : 'XLM')

/** The tokens Veil verifies on `network`: its registry's, by their issuers there. */
export function verifiedTokens(network: VeilNetworkName): PoolToken[] {
  const token = (code: string, issuer: string | null): PoolToken => ({
    key: keyOf(code, issuer),
    code,
    issuer,
    name: formatAssetLabel(code, issuer, network),
    verified: true,
  })
  const found = [token('XLM', null)]
  for (const { code, kind } of Object.values(ASSET_REGISTRY)) {
    const issuer = kind === 'native' ? null : getAssetIssuer(code, network)
    if (issuer) found.push(token(code, issuer))
  }
  if (network === 'testnet') found.push(token(BLEND_TEST_USDC_ASSET.code, BLEND_TEST_USDC_ASSET.issuer))
  return found
}

export const assetOf = (token: Pick<PoolToken, 'code' | 'issuer'>): Asset =>
  token.issuer === null ? Asset.native() : new Asset(token.code, token.issuer)

/** The pool of two tokens, as the network names it: its shares are held in a line of their own. */
export function shareAssetOf(one: Pick<PoolToken, 'code' | 'issuer'>, other: Pick<PoolToken, 'code' | 'issuer'>): LiquidityPoolAsset {
  const [a, b] = [assetOf(one), assetOf(other)].sort(Asset.compare)
  return new LiquidityPoolAsset(a, b, LiquidityPoolFeeV18)
}

export const poolIdOf = (one: Pick<PoolToken, 'code' | 'issuer'>, other: Pick<PoolToken, 'code' | 'issuer'>): string =>
  getLiquidityPoolId('constant_product', shareAssetOf(one, other).getLiquidityPoolParameters()).toString('hex')

/**
 * The lines among `balances` for pools with nothing left in them, each named by its pool's shares. Such a line keeps 1 XLM
 * locked, and while it is there the network closes neither of its tokens' lines. Horizon gives only the pool's id, but an
 * account that has a line for a pool has one for each of its tokens, so they are found among its own. With `using`, only
 * the pools of that token.
 */
export function emptyPoolLines(balances: readonly HorizonBalanceEntry[], using?: Pick<PoolToken, 'code' | 'issuer'>): LiquidityPoolAsset[] {
  const empty = new Set(balances.flatMap(({ liquidity_pool_id: id, balance }) => (id && Number(balance) === 0 ? [id] : [])))
  if (empty.size === 0) return []
  const tokens = [{ code: 'XLM', issuer: null }, ...balances.flatMap(({ asset_code: code, asset_issuer: issuer }) => (code && issuer ? [{ code, issuer }] : []))]
  const wanted = using && keyOf(using.code, using.issuer)
  return tokens
    .flatMap((one, i) => tokens.slice(i + 1).map((other) => [one, other]))
    .filter((pair) => !wanted || pair.some(({ code, issuer }) => keyOf(code, issuer) === wanted))
    .filter(([one, other]) => empty.has(poolIdOf(one, other)))
    .map(([one, other]) => shareAssetOf(one, other))
}

/** The XLM that is free again once a token is taken off an account, with that many lines of pools. Each of those locks twice as much as the token's. */
export const freedWith = (poolLines: number): number => TRUSTLINE_RESERVE_COST_XLM * (1 + 2 * poolLines)

/** Every pair of tokens Veil verifies on `network`, with the id its pool has, whether or not anybody made it. */
function verifiedPairs(network: VeilNetworkName): { id: string; tokens: [PoolToken, PoolToken] }[] {
  const tokens = verifiedTokens(network)
  return tokens.flatMap((one, i) => tokens.slice(i + 1).map((other) => ({ id: poolIdOf(one, other), tokens: [one, other] as [PoolToken, PoolToken] })))
}

export const verifiedPoolIds = (network: VeilNetworkName): string[] => verifiedPairs(network).map(({ id }) => id)

/** Horizon's record as the screen uses it; null when it is not a pool of two tokens with something in it. */
export function poolOf(record: HorizonLiquidityPoolRecord, network: VeilNetworkName): Pool | null {
  if (!Array.isArray(record.reserves) || record.reserves.length !== 2) return null
  const verified = new Map(verifiedTokens(network).map((token) => [token.key, token]))
  const sides = record.reserves.map(({ asset, amount }): PoolSide | null => {
    const parsed = parsePoolReserveAsset(asset)
    if (!parsed) return null
    const { code, issuer, priceKey } = parsed
    const token = verified.get(priceKey) ?? { key: priceKey, code, issuer, name: code, verified: false }
    return { token, reserve: balanceUnits(amount) }
  })
  const [a, b] = sides
  const totalShares = balanceUnits(record.total_shares)
  if (!a || !b || a.reserve <= 0n || b.reserve <= 0n || totalShares <= 0n) return null
  return { id: record.id, feeBp: record.fee_bp ?? LiquidityPoolFeeV18, totalShares, a, b }
}

/** "XLM and USDC". */
export const pairName = (pool: Pick<Pool, 'a' | 'b'>): string => `${pool.a.token.name} and ${pool.b.token.name}`

/** A pool's tokens that Veil does not verify, each by its code and who made it: "GOLD, from GABC…WXYZ". */
export const unverifiedIn = (pool: Pool): string[] =>
  [pool.a.token, pool.b.token].filter((token) => !token.verified).map((token) => `${token.code}, from ${shortIssuer(token.issuer)}`)

const priceOf = (token: PoolToken, prices: Prices): number | null => {
  const price = token.verified ? prices[token.key] : null
  return typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null
}

/** What `units` of a token are worth in US dollars. Null when it has no price here, or is not one Veil verifies. */
export function usdOf(token: PoolToken, units: bigint, prices: Prices): number | null {
  const price = priceOf(token, prices)
  return price === null ? null : (Number(units) / 1e7) * price
}

/**
 * What a pool holds in US dollars. Its two halves are worth about the same, so
 * when only one has a price that one counts twice. Null when neither has.
 */
export function poolSizeUsd(pool: Pool, prices: Prices): number | null {
  const a = usdOf(pool.a.token, pool.a.reserve, prices)
  const b = usdOf(pool.b.token, pool.b.reserve, prices)
  if (a !== null && b !== null) return a + b
  const one = a ?? b
  return one === null ? null : one * 2
}

/** How many of the second token the pool gives for one of the first. */
export const poolPrice = (pool: Pool): number => Number(pool.b.reserve) / Number(pool.a.reserve)

/** How far the pool's price is from the market's: 0.02 is 2%, either way. Null when the market's could not be read. */
export function awayFromMarket(pool: Pool, prices: Prices): number | null {
  const a = priceOf(pool.a.token, prices)
  const b = priceOf(pool.b.token, prices)
  if (a === null || b === null) return null
  const ratio = poolPrice(pool) / (a / b)
  // Half as much and twice as much are the same distance.
  return Math.max(ratio, 1 / ratio) - 1
}

// ── The list ───────────────────────────────────────────────────────────────

export interface ListedPool {
  pool: Pool
  sizeUsd: number | null
  /** One of its tokens is not one Veil verifies: listed only for somebody who is in it, to take their money out. */
  takeOutOnly: boolean
}

/**
 * The pools to show, largest first: those of two verified tokens, on mainnet
 * only when they hold enough, and any that `held` names, whatever they are.
 */
export function listPools(pools: readonly Pool[], prices: Prices, held: readonly string[], network: VeilNetworkName): ListedPool[] {
  return pools
    .map((pool) => {
      const takeOutOnly = !pool.a.token.verified || !pool.b.token.verified
      // Whatever stands across from a token nobody can vouch for says nothing of what the pool is worth.
      return { pool, takeOutOnly, sizeUsd: takeOutOnly ? null : poolSizeUsd(pool, prices) }
    })
    .filter(
      ({ pool, sizeUsd, takeOutOnly }) =>
        held.includes(pool.id) ||
        (!takeOutOnly && (network === 'testnet' || (sizeUsd !== null && sizeUsd >= LEAST_IN_POOL_USD))),
    )
    .sort((one, other) => (other.sizeUsd ?? -1) - (one.sizeUsd ?? -1) || one.pool.id.localeCompare(other.pool.id))
}

/**
 * The pools left off the list only because neither of their tokens' prices was
 * read, so that what they hold is not known. The screen says so.
 */
export function unsizedPools(pools: readonly Pool[], prices: Prices, held: readonly string[], network: VeilNetworkName): Pool[] {
  if (network === 'testnet') return []
  return pools.filter((pool) => pool.a.token.verified && pool.b.token.verified && !held.includes(pool.id) && poolSizeUsd(pool, prices) === null)
}

// ── Reading them ───────────────────────────────────────────────────────────

/** What Horizon said of a pool, and when, in Unix milliseconds. `old`: it said so before, and did not answer just now. */
export type PoolAnswer = PoolFetchResult & { at?: number; old?: true }

export interface PoolsRead {
  /** What Horizon said of each pool that was asked about. */
  answers: Record<string, PoolAnswer>
  prices: Prices
}

/**
 * The pools worth reading again: those on the list, those that did not answer,
 * and those left out for want of a price. The rest are small, or do not exist.
 */
export function worthAsking(read: PoolsRead, network: VeilNetworkName): string[] {
  const pools = poolsIn(read.answers, network)
  const listed = listPools(pools, read.prices, [], network).map(({ pool }) => pool.id)
  const unsized = unsizedPools(pools, read.prices, [], network).map(({ id }) => id)
  const unread = Object.entries(read.answers).flatMap(([id, { status }]) => (status === 'error' ? [id] : []))
  return [...listed, ...unsized, ...unread]
}

/** `now`, where a pool that did not answer and that somebody is in (`held`) is as it was `before`: their money does not leave the page. */
export function keepHeld(now: PoolsRead, before: PoolsRead | undefined, held: readonly string[]): PoolsRead {
  const answers = { ...now.answers }
  for (const id of held) {
    const was = before?.answers[id]
    if (answers[id]?.status === 'error' && was?.status === 'ok') answers[id] = { ...was, old: true }
  }
  return { ...now, answers }
}

/** How many pools are asked for at a time: a browser has six connections to Horizon, and one is left for the account. */
const AT_ONCE = 5
/** How long a price has once the pools have answered. A token few people trade has none, and would keep the whole list waiting. */
const PRICE_WAIT_MS = 4_000
/** How long before one that did not answer is asked once more. */
export const TRY_AGAIN_MS = 500

async function readPool(horizonUrl: string, id: string): Promise<PoolFetchResult> {
  const first = await fetchHorizonLiquidityPool(horizonUrl, id)
  // Told that it is asked too often, Horizon is not asked the same again.
  if (first.status !== 'error' || first.busy) return first
  await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS))
  return fetchHorizonLiquidityPool(horizonUrl, id)
}

/** What Horizon says of each of `ids`, a few at a time. */
export async function readEach(horizonUrl: string, ids: readonly string[]): Promise<PoolsRead['answers']> {
  const answers: PoolsRead['answers'] = {}
  const waiting = [...ids]
  const worker = async () => {
    for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) answers[id] = { ...(await readPool(horizonUrl, id)), at: Date.now() }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, ids.length) }, worker))
  return answers
}

/** What a set of answers holds, as pools. */
export const poolsIn = (answers: Record<string, PoolFetchResult>, network: VeilNetworkName): Pool[] =>
  Object.values(answers).flatMap((answer) => {
    const pool = answer.status === 'ok' ? poolOf(answer.record, network) : null
    return pool ? [pool] : []
  })

/**
 * Reads the pools `ids` names, and the market prices of the verified tokens in
 * them. Throws when none of them answered: what there is is then not known.
 */
export async function readPools(ids: readonly string[], net: VeilNetwork): Promise<PoolsRead> {
  const asked = [...new Set(ids)]
  const asking = new Map<string, { token: PoolToken; price: Promise<number | null> }>()
  const priceNow = ({ code, issuer }: PoolToken) => fetchPrice(code, issuer).catch(() => null)
  const askPrice = (token: PoolToken) => {
    if (!asking.has(token.key)) asking.set(token.key, { token, price: priceNow(token) })
  }
  // The tokens of a pair Veil verifies are known before its pool answers, so their prices are asked for meanwhile.
  for (const { id, tokens } of verifiedPairs(net.name)) if (asked.includes(id)) tokens.forEach(askPrice)
  const answers = await readEach(net.horizonUrl, asked)
  if (asked.length > 0 && Object.values(answers).every((answer) => answer.status === 'error')) {
    throw new Error('The pools could not be read just now.')
  }
  for (const { a, b } of poolsIn(answers, net.name)) for (const { token } of [a, b]) if (token.verified) askPrice(token)
  // The time counts from here, and one missed is asked for once more: while many pools are asked for, a price can wait its turn too long.
  const priced = [...asking].map(async ([key, { token, price }]) => [key, await within(price.then((first) => first ?? priceNow(token)), PRICE_WAIT_MS)] as const)
  const prices = Object.fromEntries(await Promise.all(priced))
  return { answers, prices }
}
