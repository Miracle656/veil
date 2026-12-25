// Copied from frontend/wallet/lib/yield/venues.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The places the yield screen (/yield) shows, in one group, sorted by
 * estimated yearly rate, highest first, as lib/yield/places.ts lists them for
 * the network. On testnet: Blend's test USDC, "USDC (Blend test)", in Blend's
 * two testnet lending pools and in DeFindex's official USDC vault, with
 * Spectra greyed. On mainnet: Circle's USDC in Blend's Fixed v2.1 pool, and in
 * Fixed V2 for those who have money there.
 *
 * A pool's rate is blend-sdk's estimated supply APY for the reserve: Blend's
 * published formula for what suppliers earn now, after the pool's safety fund
 * takes its share, and without BLND rewards. The vault's rate is what its
 * strategies earn, weighted by where its money is, less the vault's fee: with
 * all of it idle, 0.
 *
 * A place that could not be read is shown as unread, never as 0.
 *
 * A venue has the `kind`, `id` and `asset` lib/yield/move.ts takes, so it can
 * be handed to a move as it is.
 */
import type { Pool, Reserve } from '@blend-capital/blend-sdk'

import { loadPool } from '../blend'
import { formatApy } from '../blendReserves'
import type { VeilNetworkName } from '../network'
import {
  readManagedFunds,
  readStrategyTarget,
  readVaultFees,
  readVaultHolding,
  type DefindexNetwork,
  type ManagedFunds,
  type StrategyAllocation,
  type StrategyTarget,
  type VaultFees,
} from '../defindex'
import { getNetwork, getNetworkName } from '../network'
import { freeInPool, takeOutPlan, type TakeOutPlan } from './free'
import { largeLenderShare } from './lender'
import { placesOn } from './places'
import {
  BLEND_TEST_USDC,
  DEFINDEX_USDC_VAULT_TESTNET,
  SPECTRA_ROUTER_MAINNET,
  type BlendLendingPool,
} from './testnet'

/** A Blend lending pool or a DeFindex vault, as lib/yield/move.ts names them. */
export type VenueKind = 'pool' | 'vault'

/** What a venue shows, in the asset's smallest units where it is an amount. */
export interface VenueFigures {
  /** Estimated yearly rate: 0.1819 is 18.19%. */
  rate: number
  /** All of the asset the venue holds. */
  size: bigint
  /**
   * What can be taken out now. A pool: what it has not lent out, and on
   * mainnet exactly what its contract would pay (lib/yield/free.ts). The vault:
   * what sits idle in it, and what its strategies can take back from their
   * pools now (vaultPayable).
   */
  free: bigint
  /** The share of `size` lent out: 0.8459 is 84.59%. For the vault, the share in its strategies, which lend it. */
  lentOut: number
  /**
   * The holder's money in it: in a pool, the value of their supply, interest
   * included (not collateral, which the yield screen never posts); in the
   * vault, what their shares are worth. Null when no holder was given.
   */
  held: bigint | null
  /** On mainnet, the share of Fixed v2.1 its largest lender holds, when it could be read (lib/yield/lender.ts). */
  topLender?: number | null
}

/** One strategy of the vault: its part, where it lends, what that earns, and what its pool could pay out now. */
export interface VaultStrategy {
  allocation: StrategyAllocation
  /** Null when its instance storage could not be read. */
  target: StrategyTarget | null
  /** The estimated yearly rate of the pool reserve it supplies, or null when not read. */
  rate: number | null
  /** What the pool reserve it supplies has not lent out, in the asset's smallest units, or null when not read. */
  free: bigint | null
}

/** What the vault's figures are made from. */
export interface VaultDetails {
  /** What it manages of Blend's test USDC. */
  funds: ManagedFunds
  fees: VaultFees
  strategies: VaultStrategy[]
  /** The holder's shares, or null when no holder was given. */
  shares: bigint | null
}

export interface YieldVenue {
  kind: VenueKind
  /** The pool's or the vault's contract. */
  id: string
  /** The asset put in and taken out, by contract: Circle's USDC on mainnet, Blend's test USDC on testnet. */
  asset: string
  name: string
  /** Null when it could not be read: shown as unread, never as 0. */
  figures: VenueFigures | null
  /** Why it is unread, in a sentence; null when it was read. */
  unread: string | null
  /** A pool's status number (lib/blendStatus.ts says what it allows); null for the vault, or unread. */
  status: number | null
  /** For the vault, what its figures are made from; null for a pool, or unread. */
  vault: VaultDetails | null
  /** True for a place money may only be taken out of or moved from: Fixed V2 on mainnet. */
  takeOutOnly?: boolean
}

/** A venue shown greyed, with why it holds no test USDC. */
export interface GreyedVenue {
  id: string
  name: string
  note: string
}

/** Spectra's row: greyed, since its router answers "Contract not found" on testnet. */
export const SPECTRA_GREYED: GreyedVenue = {
  id: SPECTRA_ROUTER_MAINNET,
  name: 'Spectra',
  note: 'Mainnet only. Its router is not on testnet.',
}

/** What every rate on the screen is, in words. */
export const RATE_NOTE =
  "Rates are estimates from Blend's published formula for what suppliers earn now. They leave out BLND rewards. " +
  "The vault's rate is what its strategy's pool pays, weighted by the share of its money there, less the vault's fee."

/** The same for a network: mainnet has no vault. */
export const rateNote = (network: VeilNetworkName = getNetworkName()): string =>
  network === 'mainnet'
    ? "The rate is an estimate from Blend's published formula, on what the pool has supplied and lent out when it was read. " +
      'It is not a promise: it changes with every deposit, loan and repayment. It leaves out BLND rewards.'
    : RATE_NOTE

export interface YieldGroup {
  /** "USDC (Blend test)" on testnet, "USDC" on mainnet. */
  label: string
  /** The asset's contract. */
  asset: string
  decimals: number
  /** The venues that were read, by rate, highest first, then any that could not be read. */
  venues: YieldVenue[]
  greyed: GreyedVenue[]
  /** When it was read, in Unix ms. */
  readAt: number
}

/** Loads a Blend pool, or gives null when it cannot be read. */
export type PoolLoader = (poolId: string) => Promise<Pool | null>

/** Each pool is loaded once per read of the group, and shared by the vault's look-through. */
export function poolLoader(): PoolLoader {
  const loads = new Map<string, Promise<Pool | null>>()
  return (poolId) => {
    let load = loads.get(poolId)
    if (!load) {
      load = loadPool(poolId).catch((err: unknown) => {
        console.warn(`[yield] could not load pool ${poolId}:`, err)
        return null
      })
      loads.set(poolId, load)
    }
    return load
  }
}

const unreadVenue = (kind: VenueKind, id: string, name: string, unread: string): YieldVenue => ({
  kind,
  id,
  asset: placesOn().asset.contract,
  name,
  figures: null,
  unread,
  status: null,
  vault: null,
})

/** A pool's figures for the network's USDC, and the holder's supply in it. */
export async function readPoolVenue(
  listed: BlendLendingPool,
  holder: string | null,
  load: PoolLoader = poolLoader(),
): Promise<YieldVenue> {
  const { asset } = placesOn()
  const pool = await load(listed.id)
  if (!pool) return unreadVenue('pool', listed.id, listed.name, `Blend's ${listed.name} pool did not answer.`)
  const reserve: Reserve | undefined = pool.reserves.get(asset.contract)
  if (!reserve) return unreadVenue('pool', listed.id, listed.name, `${listed.name} does not lend ${asset.label}.`)
  let held: bigint | null = null
  if (holder) {
    try {
      held = (await pool.loadUser(holder)).getSupply(reserve)
    } catch (err) {
      console.warn(`[yield] could not read ${holder} in pool ${listed.id}:`, err)
      return unreadVenue('pool', listed.id, listed.name, `Could not read your money in ${listed.name}.`)
    }
  }
  const size = reserve.totalSupply()
  const borrowed = reserve.totalLiabilities()
  const status = pool.metadata.status
  const mainnet = getNetworkName() === 'mainnet'
  const [free, topLender] = mainnet
    ? await Promise.all([freeInPool(listed.id, asset.contract, reserve), largeLenderShare(pool, listed.id, reserve)])
    : [size > borrowed ? size - borrowed : 0n, null]
  return {
    kind: 'pool',
    id: listed.id,
    asset: asset.contract,
    name: listed.name,
    figures: {
      rate: reserve.estSupplyApy,
      size,
      free,
      lentOut: reserve.getUtilizationFloat(),
      held,
      ...(mainnet && { topLender }),
    },
    unread: null,
    status: typeof status === 'number' && Number.isInteger(status) ? status : null,
    vault: null,
  }
}

/**
 * The pool reserve a strategy supplies: what it earns, its estimated supply
 * APY, and what it has not lent out. Null when it cannot be read.
 */
async function strategyReserve(target: StrategyTarget, load: PoolLoader): Promise<{ rate: number; free: bigint } | null> {
  const pool = await load(target.pool)
  const reserve = pool?.reserves.get(target.asset)
  // A reserve at another index than the strategy names is not the one it supplies.
  if (!reserve || reserve.config.index !== target.reserveIndex) return null
  const supplied = reserve.totalSupply()
  const borrowed = reserve.totalLiabilities()
  return { rate: reserve.estSupplyApy, free: supplied > borrowed ? supplied - borrowed : 0n }
}

/**
 * What the vault can pay out now, in the asset's smallest units: what sits
 * idle in it, and what its strategies can take back from their pools.
 *
 * DeFindex's vault pays a withdrawal from its idle money first. The rest it
 * takes from each strategy in proportion to what each holds (vault/src/lib.rs,
 * `withdraw`), and a Blend pool pays out only while it stays under 100% lent
 * out (`require_utilization_below_100`), so no more than it has not lent out.
 * The strategies' part is therefore set by the pool with the least free for
 * its share of the vault's invested money. Null when a strategy holding money,
 * or its pool, could not be read.
 */
export function vaultPayable(funds: ManagedFunds, strategies: readonly VaultStrategy[]): bigint | null {
  const idle = funds.idle > 0n ? funds.idle : 0n
  if (funds.invested <= 0n) return idle
  const pools = new Map<string, { held: bigint; free: bigint }>()
  for (const { allocation, target, free } of strategies) {
    if (allocation.amount <= 0n) continue
    if (!target || free === null) return null
    const key = `${target.pool}:${target.reserveIndex}`
    pools.set(key, { held: (pools.get(key)?.held ?? 0n) + allocation.amount, free })
  }
  let unwound = funds.invested
  for (const { held, free } of pools.values()) {
    const most = (free * funds.invested) / held
    if (most < unwound) unwound = most
  }
  return idle + unwound
}

/**
 * The vault's rate: its strategies' rates, weighted by the money each holds
 * out of all it manages, less the vault's fee on gains. Null when a strategy
 * holding money has no rate. All of it idle, or nothing in it, is 0.
 */
export function vaultRate(funds: ManagedFunds, strategies: readonly VaultStrategy[], fees: VaultFees): number | null {
  if (funds.total <= 0n) return 0
  let earning = 0
  for (const { allocation, rate } of strategies) {
    if (allocation.amount <= 0n) continue
    if (rate === null) return null
    earning += Number(allocation.amount) * rate
  }
  return (earning / Number(funds.total)) * (1 - fees.vaultFeeBps / 10_000)
}

/** The vault's figures for Blend's test USDC, the look-through to where its strategies lend, and the holder's shares. */
export async function readVaultVenue(
  holder: string | null,
  load: PoolLoader = poolLoader(),
  net: DefindexNetwork = getNetwork(),
): Promise<YieldVenue> {
  const { id, name } = DEFINDEX_USDC_VAULT_TESTNET
  try {
    const [managed, fees, holding] = await Promise.all([
      readManagedFunds(id, net),
      readVaultFees(id, net),
      holder ? readVaultHolding(id, holder, net) : Promise.resolve(null),
    ])
    const index = managed.findIndex((funds) => funds.asset === BLEND_TEST_USDC.contract)
    if (index < 0) return unreadVenue('vault', id, name, `The vault does not hold ${BLEND_TEST_USDC.label}.`)
    const funds = managed[index]
    const strategies = await Promise.all(
      funds.strategies.map(async (allocation): Promise<VaultStrategy> => {
        const target = await readStrategyTarget(allocation.strategy, net).catch(() => null)
        const reserve = target ? await strategyReserve(target, load) : null
        return { allocation, target, rate: reserve?.rate ?? null, free: reserve?.free ?? null }
      }),
    )
    const rate = vaultRate(funds, strategies, fees)
    if (rate === null) return unreadVenue('vault', id, name, "Could not read what the vault's strategy earns.")
    const free = vaultPayable(funds, strategies)
    if (free === null) return unreadVenue('vault', id, name, "Could not read what the vault's strategy could pay out now.")
    let held: bigint | null = null
    if (holding) {
      const worth: bigint | undefined = holding.shares > 0n ? holding.worth[index] : 0n
      if (worth === undefined) return unreadVenue('vault', id, name, 'Could not read what your shares are worth.')
      held = worth
    }
    return {
      kind: 'vault',
      id,
      asset: BLEND_TEST_USDC.contract,
      name,
      figures: {
        rate,
        size: funds.total,
        free,
        lentOut: funds.total > 0n ? Number(funds.invested) / Number(funds.total) : 0,
        held,
      },
      unread: null,
      status: null,
      vault: { funds, fees, strategies, shares: holding ? holding.shares : null },
    }
  } catch (err) {
    console.warn('[yield] could not read the DeFindex vault:', err)
    return unreadVenue('vault', id, name, 'The DeFindex vault did not answer.')
  }
}

/** The venues that were read, by rate, highest first; those that could not be read after them, in the order given. */
export function sortVenues(venues: readonly YieldVenue[]): YieldVenue[] {
  const rateOf = (venue: YieldVenue) => venue.figures?.rate ?? Number.NEGATIVE_INFINITY
  const read = venues.filter((venue) => venue.figures !== null)
  const unread = venues.filter((venue) => venue.figures === null)
  return [...read.sort((a, b) => rateOf(b) - rateOf(a)), ...unread]
}

/**
 * Every venue in the group, read side by side, for `holder`: the spending
 * account, which lends. Null reads the venues without anyone's money in them.
 */
export async function readYieldGroup(holder: string | null, net: DefindexNetwork = getNetwork()): Promise<YieldGroup> {
  const network = getNetworkName()
  const { asset, places } = placesOn(network)
  const load = poolLoader()
  const venues = await Promise.all(
    places.map(async ({ kind, id, name, factory, takeOutOnly }): Promise<YieldVenue> => {
      if (kind === 'vault') return readVaultVenue(holder, load, net)
      const venue = await readPoolVenue({ id, name, factory: factory ?? '' }, holder, load)
      return takeOutOnly ? { ...venue, takeOutOnly } : venue
    }),
  )
  return {
    label: asset.label,
    asset: asset.contract,
    decimals: asset.decimals,
    venues: sortVenues(venues.filter((venue) => isShown(venue, holder))),
    greyed: network === 'mainnet' ? [] : [SPECTRA_GREYED],
    readAt: Date.now(),
  }
}

/**
 * A place only to take money out of is shown to those who have some there, and
 * when it could not be read, since what they have there is then not known.
 */
function isShown(venue: YieldVenue, holder: string | null): boolean {
  if (!venue.takeOutOnly) return true
  return holder !== null && (venue.figures === null || (venue.figures.held ?? 0n) > 0n)
}

/** What of the holder's money in a place can come out now, from its last read: all of it, or what there is. */
export const takeOutNow = (venue: YieldVenue): TakeOutPlan => takeOutPlan(venue.figures?.held ?? 0n, venue.figures?.free ?? 0n)

/** A higher rate elsewhere, as facts: where the money is, the read venue paying most, and the gap. */
export interface BetterRate {
  from: YieldVenue
  to: YieldVenue
  /**
   * `to`'s rate less `from`'s, in basis points of the two rates as the screen
   * shows them, to two decimals: 13 is 0.13 percentage points. 18.33% and
   * 17.34% are 99 apart, whatever digits come after the shown ones.
   */
  gapBps: number
}

/** A rate as the screen shows it (formatApy, two decimals), in basis points: 0.183349 shows as 18.33%, so 1833. Null when not a number. */
export function shownBps(rate: number): number | null {
  const shown = Number.parseFloat(formatApy(rate))
  return Number.isFinite(shown) ? Math.round(shown * 100) : null
}

/** Gaps smaller than this, 0.01 percentage points as shown, are not a higher rate. */
const LEAST_GAP_BPS = 1

/**
 * The read venue with the highest rate, when it shows a higher rate than
 * `fromId` does. Null when `fromId` pays the most, or either rate is unread.
 */
export function betterRate(venues: readonly YieldVenue[], fromId: string): BetterRate | null {
  const from = venues.find((venue) => venue.id === fromId)
  if (!from?.figures) return null
  const [best] = sortVenues(venues.filter((venue) => venue.id !== fromId))
  if (!best?.figures) return null
  const fromBps = shownBps(from.figures.rate)
  const toBps = shownBps(best.figures.rate)
  if (fromBps === null || toBps === null) return null
  const gapBps = toBps - fromBps
  return gapBps >= LEAST_GAP_BPS ? { from, to: best, gapBps } : null
}

/**
 * The better-rate line. Facts only, never advice: "Testnet v2.1 earns an
 * estimated 18.33% a year, 0.13 points more than TestnetV2 at 18.20%. Moving
 * is two transactions, approved with your passkey once." The gap is the two
 * rates' as shown, so the three numbers always agree.
 */
export function betterRateLine({ from, to, gapBps }: BetterRate): string {
  return (
    `${to.name} earns an estimated ${formatApy(to.figures?.rate)} a year, ` +
    `${(gapBps / 100).toFixed(2)} points more than ${from.name} at ${formatApy(from.figures?.rate)}. ` +
    'Moving is two transactions, approved with your passkey once.'
  )
}

/** An amount in the asset's smallest units, for people, grouped and rounded half up: 1793563280678n → "179,356.33". */
export function formatAmount(units: bigint, decimals: number = BLEND_TEST_USDC.decimals, digits = 2): string {
  const shown = Math.min(digits, decimals)
  const negative = units < 0n
  const abs = negative ? -units : units
  const scale = 10n ** BigInt(decimals - shown)
  const rounded = (abs + scale / 2n) / scale
  const unit = 10n ** BigInt(shown)
  const whole = (rounded / unit).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const fraction = (rounded % unit).toString().padStart(shown, '0')
  return `${negative && rounded > 0n ? '-' : ''}${whole}${shown > 0 ? `.${fraction}` : ''}`
}
