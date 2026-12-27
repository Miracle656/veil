/** The week of a pair's price beside a swap. */
import { WEEK_MS, isOld, pairWeekUrl, priceOf, weekChange, weekOf } from '../pairPrice'

const HOUR = 3_600_000
const now = Date.UTC(2026, 11, 26, 12)
/** Hours of trading, newest first as Horizon gives them, the price going from `first` to `last`. */
const week = (count: number, first = 8, last = 8.4) => ({
  _embedded: { records: Array.from({ length: count }, (_, i) => ({ timestamp: String(now - i * HOUR), avg: String(last - ((last - first) * i) / (count - 1)) })) },
})

it('asks for each hour of the week, with both coins named by who made them', () => {
  const asked = new URL(pairWeekUrl('https://horizon.invalid', { code: 'USDC', issuer: 'GA' }, { code: 'XLM', issuer: null }))
  expect(asked.pathname).toBe('/trade_aggregations')
  expect(Object.fromEntries(asked.searchParams)).toMatchObject({ base_asset_type: 'credit_alphanum4', base_asset_code: 'USDC', base_asset_issuer: 'GA', counter_asset_type: 'native', resolution: '3600000' })
})

it('puts the hours in order and leaves out what is older than a week', () => {
  const hours = weekOf(week(200), now)
  expect(hours[0].time).toBe(now - WEEK_MS)
  expect(hours[hours.length - 1].time).toBe(now)
})

/** The hours of a week at one price, with other prices in some of them, by how many hours ago they were. */
const steady = (price: number, odd: Record<number, number>) => {
  const body = week(169, price, price)
  for (const [ago, other] of Object.entries(odd)) body._embedded.records[Number(ago)].avg = String(other)
  return body
}

// Breaks: five trades at twice the price are the top of the week, and the rest of it is a flat line.
it('draws each hour as the middle one of itself and its two neighbours, and each end as that of the three hours there', () => {
  const hours = weekOf(steady(0.5, { 168: 0.6, 120: 1.07, 40: 0.01, 0: 0.4 }), now)
  expect(hours).toHaveLength(169)
  expect(new Set(hours.map(({ price }) => price))).toEqual(new Set([0.5]))
})

it('the line ends higher than it began where the words beside it say more', () => {
  const hours = weekOf(steady(10, { 168: 10.6, 2: 10.4, 1: 10.4, 0: 10.1 }), now)
  expect(weekChange(hours, now)).toBeCloseTo(4)
  expect(hours[168].price / hours[0].price).toBeCloseTo(1.04)
})

it('keeps a rise that lasts', () => {
  const hours = weekOf(steady(0.5, { 3: 0.95, 2: 0.95, 1: 0.95, 0: 0.95 }), now)
  expect(hours.slice(-5).map(({ price }) => price)).toEqual([0.5, 0.95, 0.95, 0.95, 0.95])
})

it('draws nothing of two coins that hardly trade', () => {
  expect(weekOf(week(23), now)).toEqual([])
  expect(weekOf(null, now)).toEqual([])
})

it('says how much more one buys than a week ago, and nothing when that is not known', () => {
  expect(weekChange(weekOf(week(169, 8, 8.4), now), now)).toBeCloseTo(5, 0)
  expect(weekChange(weekOf(week(169, 8, 7.6), now), now)).toBeCloseTo(-5, 0)
  expect(weekChange(weekOf(week(100), now), now)).toBeNull()
  expect(weekChange([], now)).toBeNull()
})

// Breaks: the last trade of the week was an odd one, and the page says that the price has doubled.
it('takes the middle one of three hours at either end for it', () => {
  expect(weekChange(weekOf(steady(10, { 168: 5, 0: 21 }), now), now)).toBe(0)
})

it('says nothing of now when the last trades are more than twelve hours old', () => {
  const hours = weekOf(week(150), now)
  expect(weekChange(hours, now + 12 * HOUR)).toBeCloseTo(5, 0)
  expect(isOld(hours[149], now + 12 * HOUR)).toBe(false)
  expect(weekChange(hours, now + 12 * HOUR + 1)).toBeNull()
  expect(isOld(hours[149], now + 12 * HOUR + 1)).toBe(true)
})

it.each([[8.6413992, '8.6414'], [11214.3, '11,214.3'], [0.115734567, '0.1157'], [0.00000034567, '0.0000003457'], [1, '1'], [0, '0']])('writes a price of %s as %s', (price, said) => {
  expect(priceOf(price)).toBe(said)
})
