/**
 * Direction-flip rules for the swap form.
 *
 * Kept beside the page rather than inside it so they can be unit-tested: the
 * page module imports @stellar/stellar-sdk, whose minified bundle does not load
 * under the wallet's jsdom Jest environment.
 *
 * Assets are matched by code AND issuer throughout (#793): two assets can share
 * a code — mainnet has eight called USDT0 — and flipping one into the other
 * would trade something the user never picked.
 */

import type { SwapAsset } from '@/lib/swapAssets'

export interface StellarAsset {
  code: string
  issuer?: string
  balance: string
  /** What of it can leave the account: less, where Stellar keeps some aside or an open offer holds it. */
  free?: string
}

/** code:issuer, or `native` for XLM — the only identity two assets can share. */
export function assetKey(a: { code: string; issuer?: string | null }): string {
  return a.issuer ? `${a.code}:${a.issuer}` : 'native'
}

/** The receive-side form of a swap asset. */
export function toDestAsset(a: SwapAsset): StellarAsset {
  return a.issuer ? { code: a.code, issuer: a.issuer, balance: '0' } : { code: 'XLM', balance: '0' }
}

/**
 * What flipping the swap direction would produce, or null when the pair cannot
 * be flipped — the receive picker only offers `destinations`, and the pay side
 * needs an asset the account actually holds, since every quote is priced
 * against a balance. Returning null keeps the toggle disabled instead of
 * leaving the form in a state the quote effect silently refuses to price.
 */
export function resolveFlip(
  source: StellarAsset | null | undefined,
  dest: StellarAsset,
  balances: StellarAsset[],
  destinations: SwapAsset[],
): { nextSource: StellarAsset; nextDest: StellarAsset } | null {
  if (!source) return null
  const nextDest = destinations.find((d) => assetKey(d) === assetKey(source))
  if (!nextDest) return null
  const nextSource = balances.find((b) => assetKey(b) === assetKey(dest))
  if (!nextSource) return null
  return { nextSource, nextDest: toDestAsset(nextDest) }
}

/** A swap the agent handed over: `/swap?from=XLM&to=USDC&amount=10`. */
export interface SwapPrefill {
  from?: string
  to?: string
  amount?: string
}

/**
 * Reads a hand-off from the query string. Anything malformed is dropped rather
 * than guessed at, so a bad link opens the ordinary empty form: codes must be
 * short uppercase tickers and the amount a plain positive number with at most
 * seven decimals (Stellar's precision).
 */
export function parseSwapPrefill(search: string): SwapPrefill {
  const q = new URLSearchParams(search)
  const code = (v: string | null) => {
    const c = v?.trim().toUpperCase()
    return c && /^[A-Z0-9]{1,12}$/.test(c) ? c : undefined
  }
  const amount = q.get('amount')?.trim()
  return {
    from: code(q.get('from')),
    to: code(q.get('to')),
    amount: amount && /^\d+(\.\d{1,7})?$/.test(amount) && Number(amount) > 0 ? amount : undefined,
  }
}

/** What stands in the form. */
export interface Wish {
  /** Null while nobody named it and it is not known what the account holds. */
  from: StellarAsset | null
  to: StellarAsset
  /** The amount, as it was typed. */
  typed: string
  /** Why it is not the coin or the amount that a link asked for. */
  why?: string
}

/** What is bought: `to`, or the first other coin when that is the one that is paid. */
export function boughtWith(from: StellarAsset | null, to: StellarAsset, destinations: SwapAsset[]): StellarAsset {
  if (!from || assetKey(from) !== assetKey(to)) return to
  return toDestAsset(destinations.find((d) => assetKey(d) !== assetKey(from))!)
}

/**
 * What is paid with, of the coins that are held: the one that was picked; else, when XLM is
 * what is wanted, another one; else XLM.
 */
export function paidWith(picked: StellarAsset | null, to: StellarAsset, held: StellarAsset[]): StellarAsset | null {
  const same = picked && held.find((coin) => assetKey(coin) === assetKey(picked))
  const other = assetKey(to) === 'native' && held.find((coin) => coin.issuer && Number(coin.balance) > 0)
  return same || other || held.find((coin) => !coin.issuer) || null
}

/**
 * What a link asks for. A code stands for the one coin that Veil knows by it, never for
 * whatever else shares it. An amount was meant for the coins it came with, so it is left out
 * when one of them cannot be used.
 */
export function linkedWish(search: string, destinations: SwapAsset[], issuerOf: (code: string) => string | null): Wish {
  const { from: code, to: wanted = 'USDC', amount = '' } = parseSwapPrefill(search)
  const issuer = code && code !== 'XLM' ? issuerOf(code) : null
  const from = code === 'XLM' || issuer ? toDestAsset({ code: code!, issuer }) : null
  const known = destinations.find((d) => d.code === wanted)
  const to = boughtWith(from, toDestAsset(known ?? destinations.find((d) => d.code === 'USDC')!), destinations)
  const why = !known ? `${wanted} cannot be bought here.` : code && !from ? `Veil does not know ${code}.` : undefined
  return why && amount ? { from, to, typed: '', why } : { from, to, typed: amount }
}

/** The same, once it is known what is held. An amount that was meant for a coin that cannot be used goes with it. */
export function onceHeld(now: Wish, held: StellarAsset[], destinations: SwapAsset[]): Wish {
  const from = paidWith(now.from, now.to, held)
  const to = boughtWith(from, now.to, destinations)
  const why =
    now.from && from && assetKey(from) !== assetKey(now.from)
      ? `You have no ${now.from.code} to swap.`
      : assetKey(to) !== assetKey(now.to)
        ? `You have no other coin to swap for ${now.to.code}.`
        : null
  return why && now.typed ? { from, to, typed: '', why } : { ...now, from, to }
}
