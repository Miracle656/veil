/**
 * What one coin bought of another on Stellar's own exchange over the last week,
 * for the line beside a swap (components/swap/PairPrice.tsx). An hour's trades
 * are one point, at their average price and not at their highest or lowest:
 * those are often one small trade against an offer that somebody forgot.
 */
import type { SwapAsset } from './swapAssets'

export interface PairHour {
  /** When the hour starts, in Unix milliseconds. */
  time: number
  /** How much of the second coin one of the first bought. */
  price: number
}

const HOUR_MS = 3_600_000
const HALF_DAY_MS = 12 * HOUR_MS
export const WEEK_MS = 7 * 24 * HOUR_MS
/** With fewer hours of trading than this in the week, a line would draw a market that is hardly there. */
const FEWEST_HOURS = 24

const named = (side: 'base' | 'counter', { code, issuer }: SwapAsset): Record<string, string> =>
  issuer
    ? { [`${side}_asset_type`]: code.length > 4 ? 'credit_alphanum12' : 'credit_alphanum4', [`${side}_asset_code`]: code, [`${side}_asset_issuer`]: issuer }
    : { [`${side}_asset_type`]: 'native' }

export function pairWeekUrl(horizonUrl: string, from: SwapAsset, to: SwapAsset): string {
  const query = new URLSearchParams({ ...named('base', from), ...named('counter', to), resolution: String(HOUR_MS), limit: '170', order: 'desc' })
  return `${horizonUrl}/trade_aggregations?${query}`
}

/**
 * Each hour at the middle price of itself and its two neighbours, so that one odd trade does
 * not stand out as a price of the week. An end has the middle price of the three hours there.
 */
const calm = (hours: PairHour[]) =>
  hours.map((hour, i) => {
    const from = Math.min(Math.max(0, i - 1), hours.length - 3)
    return { ...hour, price: hours.slice(from, from + 3).map(({ price }) => price).sort((a, b) => a - b)[1] }
  })

/** Horizon's answer as the hours of the last week, oldest first. An hour without trades is absent, and too few of them are none. */
export function weekOf(body: unknown, now: number): PairHour[] {
  const records = (body as { _embedded?: { records?: unknown } } | null)?._embedded?.records
  if (!Array.isArray(records)) return []
  const hours = (records as { timestamp?: string; avg?: string }[])
    .map(({ timestamp, avg }) => ({ time: Number(timestamp), price: Number(avg) }))
    .filter(({ time, price }) => time >= now - WEEK_MS && time <= now && Number.isFinite(price) && price > 0)
    .sort((a, b) => a.time - b.time)
  return hours.length < FEWEST_HOURS ? [] : calm(hours)
}

/** Whether an hour is too long ago to be called now. */
export const isOld = ({ time }: PairHour, now: number) => time < now - HALF_DAY_MS

/**
 * How much more the first coin buys now than a week ago, in percent, from what
 * weekOf gives. Null when nothing is known from that long ago, or of now.
 */
export function weekChange(hours: PairHour[], now: number): number | null {
  const [first, last] = [hours[0], hours[hours.length - 1]]
  if (!first || first.time > now - WEEK_MS + HALF_DAY_MS || isOld(last, now)) return null
  return ((last.price - first.price) / first.price) * 100
}

/** A price in the four digits that count: "8.6414", "0.1157", "11,214.3". */
export function priceOf(price: number): string {
  if (price >= 1) return price.toLocaleString('en-US', { maximumFractionDigits: 4 })
  return price > 0 ? price.toLocaleString('en-US', { maximumSignificantDigits: 4, maximumFractionDigits: 20 }) : '0'
}

export async function readPairWeek(horizonUrl: string, from: SwapAsset, to: SwapAsset): Promise<PairHour[]> {
  const answer = await fetch(pairWeekUrl(horizonUrl, from, to))
  return answer.ok ? weekOf(await answer.json(), Date.now()) : []
}
