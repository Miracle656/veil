/**
 * What one coin is worth in another: the middle between the best offers to buy it and the
 * best offers to sell it on Stellar's own exchange. A swap is measured against this, so it
 * is read from the ledger's order books, never from whoever names the price of the swap.
 *
 * Hardly anybody trades some pairs directly: the two offers are far apart there, while a
 * swap goes by way of USDC. So the ways by USDC, by XLM and by both are looked at too, and
 * the one where the two offers are closest to each other counts.
 *
 * For the main network. What a coin costs on the test network is made up.
 */
import { Horizon } from '@stellar/stellar-sdk'
import { USDC_MAINNET_ISSUER } from './assets'
import { NATIVE, classicAsset, sameSwapAsset, swapAssetKey, type SwapAsset } from './swapAssets'
import { LOOK_LIMIT_MS, withTimeLimit } from './txUnconfirmed'

/** Below this nothing is said of what a swap loses, in percent. Over the second one it is not made. */
const WARN_LOST = 2
const MOST_LOST = 5
/**
 * How far apart the two offers may be. A swap at the very best one is half of that away from
 * the middle, so beyond 4% it would seem to lose what is warned about, and lose nothing.
 */
const WIDEST_GAP = 0.04
/** A price is asked for with every sum that is typed, so a book serves the next ones too. */
const SERVES_MS = 30_000

const USDC: SwapAsset = { code: 'USDC', issuer: USDC_MAINNET_ISSUER }

/** About five dollars of the second coin of a book. That is XLM or a dollar, whatever is paid. */
const fiveDollarsOf = ({ issuer }: SwapAsset): number => (issuer ? 5 : 50)

/** For one coin, in another: what the best buyer gives, and what the best seller asks. */
interface Offers {
  bid: number
  ask: number
}
const NOBODY: Offers = { bid: 0, ask: Infinity }
const turned = ({ bid, ask }: Offers): Offers => ({ bid: 1 / ask, ask: 1 / bid })
const along = (...steps: Offers[]): Offers => steps.reduce((all, one) => ({ bid: all.bid * one.bid, ask: all.ask * one.ask }))
const gapOf = ({ bid, ask }: Offers): number => ask / bid - 1

interface Offer {
  price_r: { n: number; d: number }
  amount: string
}
/** As a fraction: written out, the price of a coin of little worth has too few digits. */
const priceOf = ({ price_r }: Offer): number => price_r.n / price_r.d

/**
 * The price down to which the best of `offers` are worth `enough` together. One that is worth less can stand at
 * any price, because taking it is not worth the fee to anybody: it says nothing of what a coin is worth.
 */
function priceFrom(offers: Offer[], enough: number, worth: (offer: Offer) => number): number | undefined {
  let all = 0
  const last = offers.find((offer) => (all += worth(offer)) >= enough)
  return last && priceOf(last)
}

const books = new Map<string, { offers: Offers; at: number }>()

/** The best offers in the book of two coins. A side that is empty, or a book that cannot be read, has nobody. */
async function offersFor(horizonUrl: string, coin?: SwapAsset, other?: SwapAsset): Promise<Offers> {
  if (!coin || !other) return NOBODY
  const name = [horizonUrl, swapAssetKey(coin), swapAssetKey(other)].join(' ')
  const last = books.get(name)
  // Either way: the clock can be set back.
  if (last && Math.abs(Date.now() - last.at) < SERVES_MS) return last.offers
  try {
    const book = new Horizon.Server(horizonUrl).orderbook(classicAsset(coin), classicAsset(other)).limit(20).call()
    const { bids, asks } = await withTimeLimit(book, LOOK_LIMIT_MS)
    const enough = fiveDollarsOf(other)
    const offers = {
      // Who buys `coin` offers the other one for it.
      bid: priceFrom(bids, enough, ({ amount }) => Number(amount)) ?? NOBODY.bid,
      ask: priceFrom(asks, enough, (offer) => Number(offer.amount) * priceOf(offer)) ?? NOBODY.ask,
    }
    books.set(name, { offers, at: Date.now() })
    return offers
  } catch {
    return NOBODY
  }
}

/** How much of `to` one `from` is worth. Null when no way has two offers that are close enough to say. */
export async function fairPrice(horizonUrl: string, from: SwapAsset, to: SwapAsset): Promise<number | null> {
  const [one, other] = [USDC, NATIVE].filter((coin) => !sameSwapAsset(coin, from) && !sameSwapAsset(coin, to))
  const [own, toOne, fromOne, toOther, fromOther, across] = await Promise.all([
    offersFor(horizonUrl, from, to),
    offersFor(horizonUrl, from, one),
    offersFor(horizonUrl, one, to),
    offersFor(horizonUrl, from, other),
    offersFor(horizonUrl, other, to),
    offersFor(horizonUrl, one, other),
  ])
  const best = [own, along(toOne, fromOne), along(toOther, fromOther), along(toOne, across, fromOther), along(toOther, turned(across), fromOne)]
    .reduce((so, way) => (gapOf(way) < gapOf(so) ? way : so))
  return gapOf(best) <= WIDEST_GAP ? (best.bid + best.ask) / 2 : null
}

/** What a swap loses against the market price. */
export interface Loss {
  /** In percent, and nothing when it is better than the market. Null when the market price is not known. */
  lost: number | null
  /** What is said of it. */
  word?: string
  /** Veil does not swap at this price. */
  tooMuch?: boolean
}

/** `pays` and `gets` in smallest units, `fair` as fairPrice() has it. */
export function lossOf(to: SwapAsset, pays: bigint, gets: bigint, fair: number | null): Loss {
  const worth = fair === null ? 0 : Number(pays) * fair
  const lost = (1 - Number(gets) / worth) * 100
  // Nobody gives that much more than the market: then one of the two prices is not right.
  if (!worth || lost < -MOST_LOST) return { lost: null }
  if (lost < WARN_LOST) return { lost: Math.max(0, lost) }
  const tooMuch = lost > MOST_LOST
  const said = tooMuch
    ? `This price is ${lost.toFixed(2)}% worse than the market price, so Veil does not swap at it.`
    : `You get ${lost.toFixed(2)}% less than at the market price.`
  return { lost, word: `${said}${worth < fiveDollarsOf(to) * 1e7 ? '' : ' A smaller sum may get a better price.'}`, tooMuch }
}
