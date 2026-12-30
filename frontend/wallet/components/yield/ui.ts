/**
 * What the yield screen's parts share (app/yield): the asset's name, what a
 * place is, the money held in it, when a higher rate elsewhere is stated, and
 * times in words.
 */
import { depositRefusal, placesOn } from '@/lib/yield/places'
import { betterRate, type BetterRate, type YieldVenue } from '@/lib/yield/venues'

import type { PlantStage } from './Plant'

/**
 * "USDC" on mainnet. On testnet "USDC (Blend test)": Blend's test token, not
 * the Circle test USDC the rest of the wallet uses. The network is fixed while
 * a page is open (lib/network.ts).
 */
export const ASSET = placesOn().asset.label

/** What a place is, under its name. */
export function kindOf(venue: Pick<YieldVenue, 'kind'>): string {
  return venue.kind === 'pool' ? 'Blend lending pool' : 'DeFindex vault'
}

/** The pool a vault's strategy lends in, by name, when it is one Veil itself puts no money into; null for any other, or unread. */
export function olderPoolBehind(venue: Pick<YieldVenue, 'vault'>): string | null {
  const lendsIn = (venue.vault?.strategies ?? []).map(({ target }) => target?.pool)
  return placesOn().places.find(({ id, takeOutOnly }) => takeOutOnly && lendsIn.includes(id))?.name ?? null
}

/** The spending account's money in a place, in smallest units: 0 when there is none, or it was not read. */
export const heldIn = (venue: YieldVenue): bigint => venue.figures?.held ?? 0n

/**
 * Whether a place takes money in now: the vault does, a pool unless its status
 * closes deposits. Unread places do not, nor one money may only be taken out of.
 */
export function takesDeposits(venue: YieldVenue): boolean {
  if (!venue.figures || venue.takeOutOnly) return false
  return venue.kind === 'vault' || depositRefusal(venue.status) === null
}

/** Whether all of the spending account's money in a place could come out now: the place has that much free. */
export function canPayOut(venue: YieldVenue): boolean {
  const held = heldIn(venue)
  return venue.figures !== null && held > 0n && venue.figures.free >= held
}

/**
 * A higher rate is stated from one percentage point up, between the two rates
 * as shown: 18.36% and 17.36% are 1.00 apart; 18.33% and 17.34% are 0.99.
 */
export const LEAST_POINTS = 1

/**
 * The higher rate stated for money in `from`, or null. Stated only when another
 * place that takes deposits shows a rate at least one percentage point more,
 * and `from` has free all the money there is to move. It is a fact, not advice.
 */
export function betterRateFor(venues: readonly YieldVenue[], from: YieldVenue): BetterRate | null {
  if (!canPayOut(from)) return null
  const better = betterRate(
    venues.filter((venue) => venue.id === from.id || takesDeposits(venue)),
    from.id,
  )
  if (!better) return null
  return better.gapBps >= LEAST_POINTS * 100 ? better : null
}

/** One whole unit of the asset, in its smallest units (7 decimals). */
const WHOLE = 10_000_000n

/**
 * How grown the yield screen's plant is for `held`, the spending account's
 * money in the places in smallest units: a seed for none, then a stage more
 * for under 10, under 100, under 1,000, and 1,000 or more, in flower.
 */
export function plantStage(held: bigint): PlantStage {
  if (held <= 0n) return 0
  if (held < 10n * WHOLE) return 1
  if (held < 100n * WHOLE) return 2
  if (held < 1_000n * WHOLE) return 3
  return 4
}

/**
 * The estimated yearly rate on all of `venues`' money of the spending
 * account's together: each place's rate weighted by what is in it. Null when
 * nothing of it is in a place that was read.
 */
export function rateOnHeld(venues: readonly YieldVenue[]): number | null {
  let weight = 0
  let sum = 0
  for (const venue of venues) {
    const held = Number(heldIn(venue))
    if (!venue.figures || held <= 0) continue
    weight += held
    sum += held * venue.figures.rate
  }
  return weight > 0 ? sum / weight : null
}

/** Whether a transaction's error says the network did not confirm it in time: then it may still have gone through. */
export const timedOut = (message: string): boolean => /timed out/i.test(message)

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/** "18 December 2026, 10:02 UTC": a read's time, the same for whoever repeats it. */
export function utcTime(ms: number): string {
  const at = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${two(at.getUTCHours())}:${two(at.getUTCMinutes())} UTC`
}
