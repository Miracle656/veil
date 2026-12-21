/**
 * How the cash-out picker draws a bank: a logo, a short name for chips, and
 * which banks are offered before anyone types.
 *
 * Kept apart from `nigerianBanks.ts` on purpose. That table holds the payout
 * codes that move money, and every row in it is asserted; this one is display
 * only. It is keyed by payout code, and nothing in it can change where a payout
 * goes. A code missing here gets the lettered disc, never another bank's logo.
 *
 * The logos are the ones the mobile app shows (nigerianbanks.xyz), copied into
 * /public/banks at 96px so the picker makes no third-party request and works
 * offline. Their file names are that site's slugs, which are NOT payout codes:
 * see the note in the mobile app's `lib/nigerianBanks.ts`.
 */
import { NIGERIAN_BANKS, type NigerianBank } from './nigerianBanks'

export interface BankMarkInfo {
  /** Served path of the logo, or null for the lettered disc. */
  logo: string | null
  /** What a chip says. Chips are narrow: "Kuda" fits, the legal name does not. */
  short?: string
  /** Offered as a chip before anything is typed. */
  popular?: boolean
  /** Overrides the derived initials, for a one-word name that wants two letters. */
  badge?: string
}

const MARKS: Record<string, BankMarkInfo> = {
  '044': { logo: '/banks/access-bank.png', short: 'Access', popular: true },
  '058': { logo: '/banks/guaranty-trust-bank.png', short: 'GTBank', badge: 'GT', popular: true },
  '011': { logo: '/banks/first-bank-of-nigeria.png' },
  '057': { logo: '/banks/zenith-bank.png' },
  '033': { logo: '/banks/united-bank-for-africa.png' },
  '090267': { logo: '/banks/kuda-bank.png', short: 'Kuda', popular: true },
  '100004': { logo: '/banks/paycom.png', short: 'OPay', popular: true },
  '100033': { logo: '/banks/palmpay.png', short: 'PalmPay', popular: true },
  '090405': { logo: '/banks/moniepoint-mfb-ng.png', short: 'Moniepoint', popular: true },
  '035': { logo: '/banks/wema-bank.png' },
  '232': { logo: '/banks/sterling-bank.png' },
  '070': { logo: '/banks/fidelity-bank.png' },
  '214': { logo: '/banks/first-city-monument-bank.png' },
  '039': { logo: '/banks/stanbic-ibtc-bank.png' },
  '076': { logo: '/banks/polaris-bank.png' },
}

/** The keys this module has marks for, for the integrity test. */
export const BANK_MARK_CODES: readonly string[] = Object.keys(MARKS)

/** How to draw a bank, by payout code. An unknown code gets the lettered disc. */
export function bankMark(code: string): BankMarkInfo {
  return Object.prototype.hasOwnProperty.call(MARKS, code) ? MARKS[code] : { logo: null }
}

/** Up to two letters for the disc behind a bank's logo. */
export function bankInitials(name: string, mark: BankMarkInfo = { logo: null }): string {
  if (mark.badge) return mark.badge
  const words = (mark.short ?? name).trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].charAt(0).toUpperCase()
  return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase()
}

/** The banks offered as chips before anyone types, in table order. */
export const POPULAR_BANKS: NigerianBank[] = NIGERIAN_BANKS.filter((bank) => bankMark(bank.code).popular)

/**
 * Split a bank name around the typed text so the match can be bolded:
 * "**Fir**st Bank". Case-insensitive, but the bank's own casing is kept.
 */
export function highlight(name: string, query: string): { text: string; hit: boolean }[] {
  if (!query) return [{ text: name, hit: false }]
  const at = name.toLowerCase().indexOf(query.toLowerCase())
  if (at === -1) return [{ text: name, hit: false }]
  return [
    { text: name.slice(0, at), hit: false },
    { text: name.slice(at, at + query.length), hit: true },
    { text: name.slice(at + query.length), hit: false },
  ].filter((part) => part.text !== '')
}
