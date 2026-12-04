import type { Wrapped } from './types'
import { WRAPPED_YEAR } from './types'
import { USDC_ISSUER } from './analyze'

/**
 * A made-up year for the "see an example" button, so someone without an
 * address to hand can see what they would get.
 *
 * Nobody's real account. The accounts in it are plainly labelled placeholders,
 * not addresses, and the page marks every card of it as a sample.
 */
const y = WRAPPED_YEAR
const day = (m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`

// A believable year: quiet start, a busy spring, a summer lull, a strong finish.
const perMonth = [9, 14, 31, 38, 22, 8, 5, 17, 26, 34, 41, 12]
const days: Record<string, number> = {}
perMonth.forEach((count, m) => {
  for (let i = 0; i < count; i++) {
    const d = 1 + ((i * 7 + m * 3) % 27)
    const key = day(m + 1, d)
    days[key] = (days[key] ?? 0) + 1
  }
})
days[day(11, 14)] = 9

const byHour = [2, 1, 0, 0, 0, 1, 3, 6, 9, 12, 14, 13, 11, 12, 15, 17, 16, 21, 28, 31, 26, 19, 11, 5]

export const SAMPLE: Wrapped = {
  address: 'SAMPLE',
  year: y,
  sample: true,
  truncated: false,
  coveredFrom: null,
  totals: { transactions: perMonth.reduce((a, b) => a + b, 0), operations: 412, activeDays: Object.keys(days).length },
  first: { at: `${day(1, 4)}T20:57:00Z`, kind: 'received', amount: 250, code: 'XLM', usd: 51.2 },
  biggest: { at: `${day(11, 14)}T18:20:00Z`, kind: 'sent', amount: 1200, code: 'USDC', usd: 1200 },
  money: { sentUsd: 6840.5, receivedUsd: 7412.25, sentCount: 148, receivedCount: 61, unpricedMoves: 3 },
  assets: [
    { code: 'USDC', issuer: USDC_ISSUER, moves: 121, sent: 5100, received: 5900, usd: 11000, domain: 'circle.com' },
    { code: 'XLM', issuer: '', moves: 84, sent: 9200, received: 8100, usd: 3252.75 },
    { code: 'EURC', issuer: 'SAMPLE-ISSUER-1', moves: 22, sent: 800, received: 950, usd: null, domain: 'circle.com' },
    { code: 'AQUA', issuer: 'SAMPLE-ISSUER-2', moves: 14, sent: 40000, received: 61000, usd: null, domain: 'aqua.network' },
    { code: 'yXLM', issuer: 'SAMPLE-ISSUER-3', moves: 6, sent: 300, received: 300, usd: null, domain: 'ultracapital.xyz' },
  ],
  people: {
    paid: [
      { address: 'A friend', count: 34, usd: 1870, amounts: { USDC: 1870 } },
      { address: 'An exchange', count: 21, usd: 2950, amounts: { XLM: 14000 }, memoRequired: true },
      { address: 'A shop', count: 12, usd: 640, amounts: { USDC: 640 } },
      { address: 'A colleague', count: 9, usd: 410, amounts: { USDC: 410 } },
      { address: 'Family', count: 7, usd: 525, amounts: { XLM: 2600 } },
    ],
    paidBy: [{ address: 'An employer', count: 12, usd: 6000, amounts: { USDC: 6000 } }],
    unique: 27,
    oneOffs: 9,
  },
  services: [
    { domain: 'circle.com', verified: true, via: 'asset', detail: 'USDC', name: 'Circle' },
    { domain: 'aqua.network', verified: true, via: 'asset', detail: 'AQUA', name: 'Aquarius' },
    { domain: 'ultracapital.xyz', verified: true, via: 'asset', detail: 'yXLM', name: 'Ultra Capital' },
    { domain: 'example-anchor.com', verified: false, via: 'payment', detail: 'sample' },
  ],
  rhythm: {
    byHour,
    byMonth: perMonth,
    partOfDay: 'evening',
    partShare: 0.44,
    busiestDay: { date: day(11, 14), count: 9 },
    days,
    streak: { days: 11, from: day(4, 6), to: day(4, 16) },
    eras: perMonth.map((count, month) => ({
      month,
      count,
      lead: (['receiving', 'sending', 'sending', 'trading', 'trading', 'setup', null, 'contracts', 'contracts', 'sending', 'sending', 'receiving'] as const)[month],
    })),
  },
  trading: {
    swaps: 46,
    fills: 131,
    pairs: [
      { pair: 'USDC / XLM', count: 74 },
      { pair: 'EURC / USDC', count: 29 },
      { pair: 'AQUA / XLM', count: 18 },
    ],
  },
  contracts: {
    calls: 38,
    distinct: 4,
    top: [
      { address: 'A lending pool', count: 21 },
      { address: 'A swap router', count: 11 },
      { address: 'A name service', count: 6 },
    ],
  },
  fees: { xlm: 0.61, usd: 0.11, paid: 249, covered: 8 },
  junk: { count: 1274, senders: 96 },
  trustlines: { added: 4, removed: 1 },
  persona: { id: 'regular', why: `active on ${Object.keys(days).length} days` },
}
