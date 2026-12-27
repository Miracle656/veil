import type { Pool } from '../shared/lib/pools/list';

type Both = { a: bigint; b: bigint };
type Held = { a: Pick<Pool['a'], 'reserve'>; b: Pick<Pool['b'], 'reserve'>; totalShares: bigint };

/** Half a cent: no allowance is more than that. */
const MOST = 50_000n;

/**
 * What a share of a pool gives back, with what Stellar's rounding keeps of it. When money goes in, up to one smallest
 * unit of the other token and up to one share are rounded away. That is nothing anybody lost, and "1 XLM" that was put
 * in must not be called "0.99 XLM" for it. An amount that is so small that the rounding is a part of it is left as it is.
 */
export function withRounding({ a, b, totalShares }: Held, back: Both): Both {
  const whole = (units: bigint, mine: bigint, other: bigint): bigint => {
    if (units <= 1n || other <= 0n || totalShares <= 0n) return units;
    const kept = 3n + mine / other + mine / totalShares;
    return units + (kept <= MOST && kept * 1_000n <= units ? kept : 1n);
  };
  return { a: whole(back.a, a.reserve, b.reserve), b: whole(back.b, b.reserve, a.reserve) };
}
