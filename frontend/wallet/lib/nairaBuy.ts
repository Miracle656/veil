/**
 * Buying with naira when the person wants USDC.
 *
 * The naira service can only deliver XLM. So "buy USDC" is two steps: buy XLM,
 * then convert it on the Swap screen. Nothing here signs or sends anything;
 * the person confirms the conversion themselves.
 */
import { cashOutStand, purchaseStand } from './nairaOrderState'
import type { NairaCoin } from './ngn'

/** What the person wants to end up holding. */
export type BuyWant = 'usdc' | 'xlm'

/** The only coin the naira service delivers. */
export const DELIVERED_COIN: NairaCoin = 'xlm'

/**
 * XLM left behind when converting: a new account must keep 1 XLM, holding USDC
 * locks 0.5 more, and the rest pays network fees.
 */
export const XLM_KEPT_BACK = 2

const WANT_KEY = 'veil_ngn_buy_want'

export function parseBuyWant(raw: unknown): BuyWant {
  return raw === 'xlm' ? 'xlm' : 'usdc'
}

/** Remembered so someone back from their bank app is still offered the conversion. */
export function rememberBuyWant(want: BuyWant): void {
  try { window.localStorage.setItem(WANT_KEY, want) } catch { /* private window */ }
}

export function loadBuyWant(): BuyWant {
  try { return parseBuyWant(window.localStorage.getItem(WANT_KEY)) } catch { return 'usdc' }
}

/** How much of a delivery to offer for conversion, or null when too little arrived. */
export function convertibleXlm(deliveredXlm: number): string | null {
  if (!Number.isFinite(deliveredXlm)) return null
  const amount = Math.floor((deliveredXlm - XLM_KEPT_BACK) * 100) / 100
  return amount > 0 ? amount.toFixed(2) : null
}

/** The Swap screen, set up to turn the delivered XLM into USDC. */
export function convertPath(deliveredXlm: number): string {
  const amount = convertibleXlm(deliveredXlm)
  return `/swap?from=XLM&to=USDC${amount ? `&amount=${amount}` : ''}`
}

/**
 * Where a purchase in naira is. `waiting`: for the transfer, and there is time for it.
 * `expired`: its time is over, and nobody has seen a transfer. `moving`: under way, and
 * no more is known. `unclear`: a word that nobody knows. The others are as in
 * lib/nairaOrderState.ts, which reads the words.
 */
export type OnrampStage = 'waiting' | 'expired' | 'unclear' | 'moving' | 'returning' | 'returned' | 'cancelling' | 'failed' | 'done'

export function onrampStage(status: string, secondsLeft: number): OnrampStage {
  const said = cashOutStand(status)
  if (said === 'unknown') return 'unclear'
  if (said === 'expired') return 'expired'
  const stand = purchaseStand(status)
  return stand === 'waiting' && secondsLeft <= 0 ? 'expired' : stand
}

/**
 * What to tell someone buying USDC before they pay, in one line.
 *
 * The naira service delivers XLM and Veil swaps it, so the page used to say
 * only how much XLM the naira bought, even with USDC selected. Someone paying
 * for USDC has to be told about how much USDC. `usdcQuote` is the market's
 * answer for the XLM that will be swapped; null while it is being fetched or
 * when the market gave no price.
 */
export function usdcBuyLine(input: {
  boughtXlm: number | null
  usdcQuote: number | null
  quoting: boolean
}): string {
  const { boughtXlm, usdcQuote, quoting } = input
  if (boughtXlm === null || !(boughtXlm > 0)) return 'Enter an amount to see how much USDC you get.'
  if (convertibleXlm(boughtXlm) === null) {
    return `Too little to swap to USDC: the first ${XLM_KEPT_BACK} XLM stays in your account. Enter a larger amount.`
  }
  if (usdcQuote !== null && usdcQuote > 0) return `You get about ${usdcQuote.toFixed(2)} USDC`
  if (quoting) return 'Working out how much USDC you get\u2026'
  return 'Could not get a USDC price just now. You can still continue: the swap uses the price at that moment.'
}
