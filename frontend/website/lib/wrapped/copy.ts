/** Words and number formats for the story. Kept apart from layout so the voice is easy to read and edit in one place. */
import type { MonthEra, Moment, PartOfDay, PersonaId, Wrapped } from './types'
import { shortAddress } from './strkey'

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3).toUpperCase())

export const int = (n: number) => Math.round(n).toLocaleString('en-US')

/** $1.2M, $5,421, $12.40, and "under a cent" for the amounts Stellar is famous for. */
export function usd(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(n >= 10_000_000_000 ? 0 : 1)}B`
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 10_000) return `$${int(n)}`
  if (n >= 100) return `$${int(n)}`
  if (n >= 0.01) return `$${n.toFixed(2)}`
  if (n > 0) return 'under 1¢'
  return '$0'
}

/** An amount in the asset's own units, without a wall of decimals. */
export function units(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1000) return int(n)
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return n.toLocaleString('en-US', { maximumSignificantDigits: 2, maximumFractionDigits: 7 })
}

export const plural = (n: number, one: string, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`

export const dayAndMonth = (iso: string) => {
  const d = new Date(iso)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`
}
/** A "2026-03-14" key, which must not be shifted by the time zone on the way back. */
export const dayFromKey = (key: string) => {
  const [, m, d] = key.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}`
}
export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

/** The name to show for the other side of a payment: a confirmed service, else a short address. */
export function partyName(p: { address: string; domain?: string; verified?: boolean }): string {
  return p.domain && p.verified ? p.domain : shortAddress(p.address)
}

export function momentLine(m: Moment): string {
  const amount = m.amount !== undefined && m.code ? `${units(m.amount)} ${m.code}` : ''
  switch (m.kind) {
    case 'created':
      return amount ? `Your account was born, with ${amount} to its name.` : 'Your account was born.'
    case 'sent':
      return `You sent ${amount}${m.counterparty ? ` to ${shortAddress(m.counterparty)}` : ''}.`
    case 'received':
      return `${amount} landed in your account${m.counterparty ? `, from ${shortAddress(m.counterparty)}` : ''}.`
    case 'swapped':
      return amount ? `You swapped your way into ${amount}.` : 'You made a swap.'
    case 'trusted':
      return m.code ? `You opened the door to ${m.code}.` : 'You added a new asset.'
    case 'contract':
      return 'You called a smart contract. Straight to business.'
    case 'offer':
      return 'You put an offer on the market.'
    default:
      return 'You made your first move of the year.'
  }
}

export function transactionsQuip(n: number): string {
  if (n === 0) return 'Not one sent. The money came to you.'
  if (n < 10) return 'Quality over quantity.'
  if (n < 60) return 'About one a week. A steady habit.'
  if (n < 365) return 'Enough to call it a routine.'
  if (n < 2000) return 'More than one a day. You were busy.'
  return 'Are you a person or a payments company?'
}

export function daysQuip(days: number): string {
  if (days <= 3) return 'In, out, done.'
  if (days < 30) return 'You picked your moments.'
  if (days < 120) return 'A regular, by any measure.'
  if (days < 300) return 'The network knows your face.'
  return 'Did you take a single day off?'
}

export function moneyQuip(total: number): string {
  if (total < 1) return 'Small numbers. They still count.'
  if (total < 100) return 'Pocket money, moved with purpose.'
  if (total < 5000) return 'Real money, real fast.'
  if (total < 100_000) return 'That is a serious year.'
  if (total < 5_000_000) return 'Somebody is doing well.'
  return 'We checked that number twice.'
}

export function feesQuip(feeUsd: number, paid: number): string {
  if (paid === 0) return 'Someone else picked up the bill every time.'
  if (feeUsd < 0.01) return 'For the whole year. Not per transaction.'
  if (feeUsd < 1) return 'The whole year. Less than a bottle of water.'
  if (feeUsd < 20) return 'A year of moving money, for the price of lunch.'
  return 'Busy accounts pay their way. Still pennies each.'
}

export function junkQuip(n: number): string {
  if (n < 10) return 'A few strangers tried their luck.'
  if (n < 200) return 'You opened none of them. Good.'
  if (n < 2000) return 'Your account is popular with the wrong crowd.'
  return 'You are famous among spammers. We threw it all out.'
}

export const PART_LABEL: Record<PartOfDay, { name: string; hours: string; line: string }> = {
  morning: { name: 'Morning', hours: '5am to noon', line: 'Up early, money moving before lunch.' },
  afternoon: { name: 'Afternoon', hours: 'noon to 5pm', line: 'Business hours. Very professional.' },
  evening: { name: 'Evening', hours: '5pm to 10pm', line: 'Work first, then the wallet.' },
  night: { name: 'Night', hours: '10pm to 5am', line: 'The ledger never sleeps, and neither do you.' },
}

export const ERA_LABEL: Record<NonNullable<MonthEra['lead']>, string> = {
  sending: 'Sending season',
  receiving: 'Payday season',
  trading: 'Trading streak',
  contracts: 'Contract era',
  setup: 'Setting up shop',
}

export const PERSONA: Record<PersonaId, { name: string; line: string; trait: string }> = {
  holder: { name: 'The Quiet One', line: 'You moved rarely. When you did, you meant it.', trait: 'Patience' },
  builder: { name: 'The Contract Whisperer', line: 'While others sent payments, you talked to code.', trait: 'Curiosity' },
  trader: { name: 'The Market Regular', line: 'Buy, sell, repeat. The order book knows you by name.', trait: 'Nerve' },
  'night-owl': { name: 'The Night Owl', line: 'Your best financial decisions happen after dark.', trait: 'Stamina' },
  explorer: { name: 'The Explorer', line: 'One asset was never going to be enough for you.', trait: 'Range' },
  giver: { name: 'The Paymaster', line: 'Money left your account like it had somewhere to be.', trait: 'Generosity' },
  collector: { name: 'The Magnet', line: 'Payments find you. You do not chase them.', trait: 'Gravity' },
  regular: { name: 'The Steady Hand', line: 'No drama, no gaps. You simply kept showing up.', trait: 'Consistency' },
}

/** The four numbers worth putting on a card, in order of how much they say. */
export function headlineStats(w: Wrapped): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [
    { label: 'Transactions', value: int(w.totals.transactions) },
    { label: 'Days active', value: int(w.totals.activeDays) },
  ]
  // Sent and received apart, never one "moved" total: money that comes in and
  // goes out again would be counted twice, and the sum reads like a balance.
  if (w.money.sentUsd > 0) out.push({ label: 'Sent', value: usd(w.money.sentUsd) })
  if (w.money.receivedUsd > 0) out.push({ label: 'Received', value: usd(w.money.receivedUsd) })
  if (w.assets.length) out.push({ label: 'Top asset', value: w.assets[0].code })
  if (w.fees.paid > 0) out.push({ label: 'Fees, all year', value: usd(w.fees.usd) })
  if (w.contracts.calls > 0) out.push({ label: 'Contract calls', value: int(w.contracts.calls) })
  if (w.trading.swaps > 0) out.push({ label: 'Swaps', value: int(w.trading.swaps) })
  if (w.junk.count > 0) out.push({ label: 'Spam ignored', value: int(w.junk.count) })
  return out.slice(0, 6)
}

/** What goes in the post when someone shares. No address: that stays theirs to add. */
export function shareText(w: Wrapped): string {
  const p = PERSONA[w.persona.id]
  const bits = [`${int(w.totals.transactions)} transactions`, `${int(w.totals.activeDays)} days active`]
  if (w.fees.paid > 0) bits.push(`${usd(w.fees.usd)} in fees all year`)
  return `My ${w.year} on Stellar: ${bits.join(', ')}. I'm "${p.name}".\n\nGet your Stellar Wrapped by @veilonstellar:`
}
