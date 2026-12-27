/** Pools in words. */
import { withRounding } from '../../lib/poolRounding';
import { showPrice, type Pair, type PoolNow } from '../../services/pools';
import { has } from '../kit/MoveMoney';

const plain = (name: string) => !name.includes('(');

/** "1 XLM is 1.972 USDC". A token with a long name is not named again: it stands above, in the same order. */
export function priceWords({ pool, price }: PoolNow): string {
  const [a, b] = [pool.a.token.name, pool.b.token.name];
  return `1${plain(a) ? ` ${a}` : ''} is ${showPrice(price)}${plain(b) ? ` ${b}` : ''}`;
}

/** Each to the cent, rounded down. */
const cents = (pool: PoolNow['pool'], pair: Pair): [string, string] => {
  const { a, b } = withRounding(pool, pair);
  return [has(a), has(b)];
};

/** "1.00 + 1.97", in the order of the pool's name. */
export const bothWords = ({ pool }: Pick<PoolNow, 'pool'>, pair: Pair): string => cents(pool, pair).join(' + ');

/** "1.00 XLM and 1.97 USDC". */
export const spokenPair = ({ pool }: Pick<PoolNow, 'pool'>, pair: Pair): string => {
  const [a, b] = cents(pool, pair);
  return `${a} ${pool.a.token.name} and ${b} ${pool.b.token.name}`;
};

/** "0.30%". */
export const feeWords = (fee: number): string => `${(fee * 100).toFixed(2)}%`;
