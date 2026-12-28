/** What the owner's screen (app/receive/addresses) and the payer's page (app/pay) say of an address and of what came in for it. */
import { formatTxAmount } from '@/lib/formatTxAmount'
import { DEPOSIT_ASSETS, type AskedFor, type DepositAsset } from '@/lib/depositAddresses'
import type { AddressKind } from '@/lib/depositKind'
import type { CameIn } from '@/lib/muxedDeposits'
import { formatUnits } from '@/lib/yield/units'

/** "1,250.5", with every digit there is. */
export const figure = (units: bigint): string => formatTxAmount(formatUnits(units))

/** As long as this, a figure and its asset may not fit on one line of a phone. */
const LONG = 12
/** "1,250.5 USDC", never broken between the two. A long one may be, or it would break inside its digits. */
export function money(amount: bigint, asset: string): string {
  const digits = figure(amount)
  return `${digits}${digits.length > LONG ? ' ' : '\u00A0'}${asset}`
}

const eachOf = (totals: CameIn['totals']): string[] =>
  DEPOSIT_ASSETS.flatMap((asset) => (totals[asset] ? [money(totals[asset], asset)] : []))

/** "XLM", "XLM and USDC", "XLM, USDC or EURC". */
export const listOf = (each: readonly string[], last: 'and' | 'or'): string =>
  each.length < 2 ? each.join('') : `${each.slice(0, -1).join(', ')} ${last} ${each.at(-1)}`

/** What came in, as a figure: "5 XLM", "5 XLM + 2 USDC". Empty when nothing did. */
export const cameInFigure = ({ totals }: CameIn): string => eachOf(totals).join(' + ')

/** The same in a sentence: "5 XLM and 2 USDC". */
export const moneyOf = (totals: CameIn['totals']): string => listOf(eachOf(totals), 'and')

/** All that was asked for came in, or more. An address with no set amount is never done: it is made to be paid again. */
export const isPaid = <A extends AskedFor>(asked: A, { state }: CameIn): asked is A & { asset: DepositAsset; amount: bigint } =>
  asked.asset !== null && asked.amount !== null && (state === 'paid' || state === 'over')

/** What an address asks its payer for. An account takes what it was told to hold, and nothing else. */
export function asksFor({ asset, amount, kind }: AskedFor & { kind?: AddressKind }): string {
  if (!asset) return kind === 'account' ? 'Any amount of XLM, or of USDC or EURC if it can hold them' : 'Any amount, in any asset'
  return amount === null ? `Any amount of ${asset}` : `Asks for ${money(amount, asset)}`
}

/** How it stands, in a word or a few. An address with no set amount is never "paid": more can always come. */
export function standing({ amount }: AskedFor, { state }: CameIn): { word: string; tone: 'up' | 'off' | undefined } {
  if (state === 'waiting') return { word: 'Waiting', tone: 'off' }
  if (state === 'part') return { word: 'Part paid', tone: undefined }
  if (state === 'over') return { word: 'Paid more than asked', tone: 'up' }
  return { word: amount === null ? 'Came in' : 'Paid', tone: 'up' }
}

/** The same in a sentence, with the amounts, for one that can still be paid. One that is paid has a receipt instead. */
export function standingInFull({ asset, amount }: AskedFor, { state, totals }: CameIn): string {
  if (asset === null || amount === null) return state === 'waiting' ? 'Nothing came in yet' : `${moneyOf(totals)} came in so far`
  if (state === 'waiting') return `Waiting for ${money(amount, asset)}`
  const came = totals[asset] ?? 0n
  return `${money(came, asset)} came in, ${money(amount - came, asset)} still to come`
}
