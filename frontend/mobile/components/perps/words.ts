/** Figures of perps in words. Money is in USDC units, prices in dollars with 14 decimals. */
import { formatGuardPrice, formatUsdc, type MarketNow, type PositionNow, type Side } from '../../services/perps';

const CENT = 100_000n;

/** "$61,204.12", with the decimals of its market. */
export const dollars = (price: string): string => {
  const [whole, part] = price.split('.');
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${part ? `.${part}` : ''}`;
};

/** What somebody has or gets back: never more than there is. "4.97"; under a cent, as it is. */
export function gets(units: bigint): string {
  const floor = units > 0n ? units : 0n;
  return floor > 0n && floor < CENT ? formatUsdc(floor) : formatUsdc((floor / CENT) * CENT, 2);
}

/** "+0.10", "−1.25", "0.00". A small one with four decimals, so that a loss is never shown as none. */
export function signed(units: bigint): string {
  const abs = units < 0n ? -units : units;
  const said = formatUsdc(abs, abs < 10n * CENT ? 4 : 2);
  return Number(said) === 0 ? '0.00' : `${units < 0n ? '−' : '+'}${said}`;
}

/** "5", "2.5": a sum that was typed or set, without empty decimals. */
export const plain = (units: bigint): string => formatUsdc(units).replace(/\.?0+$/, '');

/** "+6.16% in 24 hours". */
export const dayWords = (change: number | null): string | null =>
  change === null ? null : `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change).toFixed(2)}% in 24 hours`;

export const asNumber = (price: bigint): number => Number(price) / 1e14;

/** "Your 5x long, from $0.12012". The market is named when another one is looked at. */
export const positionWords = ({ leverage, side, pair, position, info }: PositionNow, here: string): string =>
  `Your ${leverage ? `${leverage}x ` : ''}${side}${pair === here ? '' : ` on ${pair}`}, from ${dollars(formatGuardPrice(position.entryPrice, info.digits))}`;

/** TalkBack, for the picture. */
export function spokenChart({ now, since, side, liquidation }: { now: MarketNow; since: string; side: Side; liquidation: string | null }): string {
  const stretch = since.replace(/^Last/, 'over the last');
  const price = now.price ? `now ${dollars(now.price)}` : 'without a price now';
  const day = dayWords(now.change);
  const lose = liquidation ? ` You lose your money when it ${side === 'long' ? 'falls' : 'rises'} to ${liquidation}.` : '';
  return `${now.info.code} ${stretch}, ${price}${day ? `, ${day}` : ''}.${lose}`;
}
