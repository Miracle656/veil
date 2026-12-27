/**
 * What one coin is worth in another: the middle between the best offers to buy it and the
 * best offers to sell it on Stellar's own exchange. A swap is measured against this, so it
 * is read from the ledger's order books, never from whoever names the price of the swap.
 *
 * Hardly anybody trades some pairs directly: the two offers are far apart there, while a
 * swap goes by way of USDC. So the ways by USDC, by XLM and by both are looked at too, and
 * the one where the two offers are closest to each other counts.
 */
import { Horizon } from '@stellar/stellar-sdk';

import { LOOK_LIMIT_MS, withTimeLimit } from '../shared/lib/txUnconfirmed';
import { getAssetIssuer } from './assets';
import { getNetwork } from './network';
import { NATIVE, classicAsset, sameSwapAsset, swapAssetKey, type SwapAsset } from './swapAssets';

/**
 * How far apart the two may be. A swap at the very best offer is half of that away from the
 * middle, so beyond 4% it would seem to lose the 2% that is warned about (services/swap.ts),
 * and lose nothing. On 26 December 2026 the best way of each of the 15 pairs had 0.06% to
 * 1.36%, and XLM with USDT0 directly, which hardly anybody trades, had 27%.
 */
const WIDEST_GAP = 0.04;

/** How much of a coin is worth about five dollars. One of those that are not here is worth about a dollar. */
const FIVE_DOLLARS: Record<string, number> = { XLM: 50, AQUA: 25_000 };
export const fiveDollarsOf = ({ code }: SwapAsset): number => FIVE_DOLLARS[code] ?? 5;

/** For one coin, in another: what the best buyer gives, and what the best seller asks. */
interface Offers {
  bid: number;
  ask: number;
}
const NOBODY: Offers = { bid: 0, ask: Infinity };
const turned = ({ bid, ask }: Offers): Offers => ({ bid: 1 / ask, ask: 1 / bid });
const along = (...steps: Offers[]): Offers => steps.reduce((all, one) => ({ bid: all.bid * one.bid, ask: all.ask * one.ask }));
const gapOf = ({ bid, ask }: Offers): number => ask / bid - 1;

/**
 * The price down to which the best of `offers` give five dollars of `coin` together. One that gives less can stand at
 * any price, because taking it is not worth the fee to anybody: it says nothing of what a coin is worth.
 */
function priceOf(offers: { price_r: { n: number; d: number }; amount: string }[], coin: SwapAsset): number | undefined {
  let all = 0;
  const last = offers.find(({ amount }) => (all += Number(amount)) >= fiveDollarsOf(coin));
  // As a fraction: written out, the price of a coin of little worth has too few digits.
  return last && last.price_r.n / last.price_r.d;
}

/** A price is asked for with every sum that is typed, so a book serves the next ones too: as long as the exchange's own price is good for. */
const SERVES_MS = 30_000;
const books = new Map<string, { offers: Offers; at: number }>();

/** The best offers in the book of two coins. A side that is empty, or a book that cannot be read, has nobody. */
async function offersFor(coin?: SwapAsset, other?: SwapAsset): Promise<Offers> {
  if (!coin || !other) return NOBODY;
  const { horizonUrl } = getNetwork();
  const name = [horizonUrl, swapAssetKey(coin), swapAssetKey(other)].join(' ');
  const last = books.get(name);
  // Either way: the phone's clock can be set back.
  if (last && Math.abs(Date.now() - last.at) < SERVES_MS) return last.offers;
  try {
    const book = new Horizon.Server(horizonUrl).orderbook(classicAsset(coin), classicAsset(other)).limit(20).call();
    const { bids, asks } = await withTimeLimit(book, LOOK_LIMIT_MS);
    // Who buys `coin` offers the other one for it.
    const offers = { bid: priceOf(bids, other) ?? NOBODY.bid, ask: priceOf(asks, coin) ?? NOBODY.ask };
    books.set(name, { offers, at: Date.now() });
    return offers;
  } catch {
    return NOBODY;
  }
}

/** How much of `to` one `from` is worth. Null when no way has two offers that are close enough to say. */
export async function fairPrice(from: SwapAsset, to: SwapAsset): Promise<number | null> {
  const usdc = { code: 'USDC', issuer: getAssetIssuer('USDC', getNetwork().name) };
  const [one, other] = [usdc, NATIVE].filter((coin) => !sameSwapAsset(coin, from) && !sameSwapAsset(coin, to));
  const [own, toOne, fromOne, toOther, fromOther, across] = await Promise.all([
    offersFor(from, to),
    offersFor(from, one),
    offersFor(one, to),
    offersFor(from, other),
    offersFor(other, to),
    offersFor(one, other),
  ]);
  const best = [own, along(toOne, fromOne), along(toOther, fromOther), along(toOne, across, fromOther), along(toOther, turned(across), fromOne)]
    .reduce((so, way) => (gapOf(way) < gapOf(so) ? way : so));
  return gapOf(best) <= WIDEST_GAP ? (best.bid + best.ask) / 2 : null;
}
