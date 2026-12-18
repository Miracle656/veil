/**
 * What the yield screen's parts share (app/yield): the asset's name, what a
 * place is, the money held in it, when a higher rate elsewhere is stated, and
 * times in words.
 */
import { poolStatusInfo } from '@/lib/blendStatus'
import { BLEND_TEST_USDC } from '@/lib/yield/testnet'
import { betterRate, type BetterRate, type YieldVenue } from '@/lib/yield/venues'

/** "USDC (Blend test)": Blend's test token, not the Circle test USDC the rest of the wallet uses. */
export const ASSET = BLEND_TEST_USDC.label

/** What a place is, under its name. */
export function kindOf(venue: Pick<YieldVenue, 'kind'>): string {
  return venue.kind === 'pool' ? 'Blend lending pool' : 'DeFindex vault'
}

/** The spending account's money in a place, in smallest units: 0 when there is none, or it was not read. */
export const heldIn = (venue: YieldVenue): bigint => venue.figures?.held ?? 0n

/** Whether a place takes money in now: the vault does, a pool unless its status closes deposits. Unread places do not. */
export function takesDeposits(venue: YieldVenue): boolean {
  if (!venue.figures) return false
  return venue.kind === 'vault' || poolStatusInfo(venue.status).canSupply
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
