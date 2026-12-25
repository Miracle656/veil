/** Pools in words. */
import { showPrice, type Pair, type PoolNow } from '../../services/pools';
import { has } from '../kit/MoveMoney';

const plain = (name: string) => !name.includes('(');

/** "1 XLM is 1.972 USDC". A token with a long name is not named again: it stands above, in the same order. */
export function priceWords({ pool, price }: PoolNow): string {
  const [a, b] = [pool.a.token.name, pool.b.token.name];
  return `1${plain(a) ? ` ${a}` : ''} is ${showPrice(price)}${plain(b) ? ` ${b}` : ''}`;
}

/** To the cent, rounded down. The network keeps up to one smallest unit of what goes in, and that is not shown as a cent lost. */
const cents = (units: bigint): string => has(units > 1n ? units + 1n : units);

/** "1.00 + 1.97", in the order of the pool's name. */
export const bothWords = ({ a, b }: Pair): string => `${cents(a)} + ${cents(b)}`;

/** "1.00 XLM and 1.97 USDC". */
export const spokenPair = ({ pool }: Pick<PoolNow, 'pool'>, { a, b }: Pair): string => `${cents(a)} ${pool.a.token.name} and ${cents(b)} ${pool.b.token.name}`;

/** "0.30%". */
export const feeWords = (fee: number): string => `${(fee * 100).toFixed(2)}%`;
