/**
 * The festive season on the web wallet. The same rules as the mobile app's
 * `lib/festive.ts`, so both say and do the same thing on the same days.
 *
 * Everything here goes by the calendar of the device it runs on and switches
 * itself off without a deploy.
 */

/** 1 December to 6 January: when the mark wears snow. */
export function isFestiveSeason(now: Date = new Date()): boolean {
  const month = now.getMonth() // 0 = January
  return month === 11 || (month === 0 && now.getDate() <= 6)
}

/**
 * "Send airtime home": no Veil fee on airtime for the whole of December.
 *
 * It covers the Veil fee and nothing else: the airtime still costs what it
 * costs. It ends by itself on 1 January.
 */
export function isAirtimeFeeFree(now: Date = new Date()): boolean {
  return now.getMonth() === 11
}

/** The words for the campaign, kept the same as the mobile app's. */
export const AIRTIME_CAMPAIGN = {
  eyebrow: 'This December',
  title: 'Send airtime home',
  body: 'No Veil fee on airtime all December. Top up your own line, or anyone you want to reach.',
  reward:
    'The first 100 people to make three airtime top-ups this month get a Veil Name free for a year.',
  feeRow: 'Free this December',
} as const

/** Snow resting on one bar of the mark: a soft cap that drips over the edge. */
export function snowCapPath(x: number, y: number, w: number, depth: number): string {
  const n = Math.max(3, Math.round(w / 9))
  const step = (w - 8) / n
  const f = (v: number) => Number(v.toFixed(2))
  let d = `M ${x + 3} ${y + 3.5} Q ${x + 1} ${y - 3} ${x + 8} ${y - 3.2}`
  for (let i = 0; i < n; i++) {
    const x0 = x + 4 + i * step
    const x1 = x0 + step
    d += ` Q ${f((x0 + x1) / 2)} ${f(y - 4.2 - (i % 2 ? 0.6 : 1.6))} ${f(x1)} ${y - 3}`
  }
  d += ` Q ${x + w - 1} ${y - 3} ${x + w - 3} ${y + 3.5}`
  const drips = Math.max(2, Math.round(w / 14))
  for (let i = drips; i >= 1; i--) {
    const cx = f(x + (w * i) / (drips + 1))
    const dd = f(depth * (i % 2 ? 0.55 : 1))
    d += ` L ${f(cx + 3)} ${y + 3.5} Q ${f(cx + 2.2)} ${f(y + 3.5 + dd)} ${cx} ${f(y + 3.6 + dd)} Q ${f(cx - 2.2)} ${f(y + 3.5 + dd)} ${f(cx - 3)} ${y + 3.5}`
  }
  return `${d} Z`
}

/** The snow for the three bars of the mark, in its 96-unit box. */
export const MARK_SNOW: readonly string[] = [
  snowCapPath(22, 26, 52, 5),
  snowCapPath(28, 44, 40, 4),
  snowCapPath(34, 62, 28, 3.4),
]
