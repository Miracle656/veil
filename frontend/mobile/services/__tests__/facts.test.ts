import { CHAINS, money, perpsFact, poolsFact, yieldFact } from '../facts';
import type { Trader } from '../perps';
import type { PoolsNow } from '../pools';
import type { YieldNow } from '../yield';

const trader = (...gains: (bigint | null)[]) => ({ positions: gains.map((pnl) => ({ quote: pnl === null ? null : { pnl } })) }) as unknown as Trader;
const lent = (...held: (bigint | null)[]) => ({ places: held.map((one) => ({ held: one })) }) as unknown as YieldNow;
const pools = (...mine: ({ a: bigint; b: bigint } | null)[]) =>
  ({ has: {}, pools: mine.map((amounts) => ({ mine: amounts && { amounts }, pool: { totalShares: 10n ** 14n, a: { token: { name: 'XLM' }, reserve: 10n ** 14n }, b: { token: { name: 'USDC (Blend test)' }, reserve: 10n ** 14n } } })) }) as unknown as PoolsNow;

it('writes money rounded down, never up', () => {
  expect([money(40_000_000n), money(99_849_999_999n), money(12_345_678_999_999n), money(0n), money(500n), money(-12_300_000n)]).toEqual(['4.00', '9,984.99', '1,234,567.89', '0.00', '0.00005', '−1.23']);
  expect([money(99_850_000_000n, true), money(99_855_000_000n, true)]).toEqual(['9,985', '9,985.50']);
});

describe('the end of a strip', () => {
  it('perps: what one can do, or the gain or loss of all that is open', () => {
    expect([perpsFact(undefined), perpsFact(null), perpsFact(trader())]).toEqual(['Up to 10x', 'Up to 10x', 'Up to 10x']);
    expect(perpsFact(trader(5_000_000n, 1_000_000n))).toBe('+0.60 USDC');
    expect(perpsFact(trader(-12_300_000n))).toBe('−1.23 USDC');
    // Without a price nobody knows the gain, only that something is open.
    expect(perpsFact(trader(5_000_000n, null))).toBe('2 open');
  });

  it('yield: all that is lent, and nothing when a place did not answer', () => {
    expect(yieldFact(lent(40_000_000n, 0n))).toBe('4.00 USDC lent out');
    expect(yieldFact(lent(40_000_000n, 10_000_000n))).toBe('5.00 USDC lent out');
    expect([yieldFact(undefined), yieldFact(lent(0n)), yieldFact(lent()), yieldFact(lent(40_000_000n, null))]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('yield: also what was lent before, in its own coin', () => {
    const before = (code: string, held: bigint) => ({ lent: [{ code, held }], unread: [] });
    expect(yieldFact(lent(0n), before('XLM', 1_200_000_000n))).toBe('120.00 XLM lent out');
    expect(yieldFact(lent(40_000_000n), before('XLM', 1_200_000_000n))).toBe('4 USDC + 120 XLM lent out');
    expect(yieldFact(lent(40_000_000n), before('USDC', 10_000_000n))).toBe('5.00 USDC lent out');
  });

  it('pools: both tokens of one, or how many', () => {
    expect(poolsFact(pools({ a: 10_000_000n, b: 19_700_000n }, null))).toBe('1 XLM + 1.97 USDC');
    expect(poolsFact(pools({ a: 1n, b: 1n }, { a: 1n, b: 1n }))).toBe('In 2 pools');
    expect([poolsFact(undefined), poolsFact(pools(null)), poolsFact({ ...pools({ a: 1n, b: 1n }), has: undefined })]).toEqual([undefined, undefined, undefined]);
  });

  it('other chains: how many there are', () => expect(CHAINS).toBe('9 chains'));
});
