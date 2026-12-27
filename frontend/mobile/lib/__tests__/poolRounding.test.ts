import { withRounding } from '../poolRounding';

/** 6,369,775 XLM and 734,522 USDC: one share is worth 4 units of XLM, and one unit of USDC 8.7 of them. */
const real = { a: { reserve: 63_697_752_326_366n }, b: { reserve: 7_345_229_566_223n }, totalShares: 15_860_087_965_908n };
/** What the network gives back for what went in, as it rounds: shares down, and amounts down. */
const after = (pool: typeof real, a: bigint) => {
  const b = (a * pool.b.reserve) / pool.a.reserve;
  const [byA, byB] = [(pool.totalShares * a) / pool.a.reserve, (pool.totalShares * b) / pool.b.reserve];
  const shares = byA < byB ? byA : byB;
  return { a: (shares * pool.a.reserve) / pool.totalShares, b: (shares * pool.b.reserve) / pool.totalShares };
};

it('gives back the 1 XLM that somebody put in, and not a cent less', () => {
  expect(after(real, 10_000_000n)).toEqual({ a: 9_999_989n, b: 1_153_136n });
  const said = withRounding(real, after(real, 10_000_000n));
  expect(said.a).toBeGreaterThanOrEqual(10_000_000n);
  expect(said.b).toBeGreaterThanOrEqual(1_153_137n);
});

it.each([1_000_000n, 5_000_000n, 10_000_000n, 25_000_000n, 1_234_567_890n, 10_000_000_000n])('never says less than what went in, and at most a ten-thousandth more (%s units)', (a) => {
  const said = withRounding(real, after(real, a));
  expect(said.a >= a && said.a - a <= 20n).toBe(true);
});

it('leaves an amount as it is when the rounding is a part of it', () => {
  expect(withRounding(real, { a: 39n, b: 4n })).toEqual({ a: 40n, b: 5n });
  expect(withRounding(real, { a: 0n, b: 1n })).toEqual({ a: 0n, b: 1n });
});

it('adds no cent where one unit of the other token is worth more than one', () => {
  const dear = { a: { reserve: 10n ** 15n }, b: { reserve: 10n ** 9n }, totalShares: 10n ** 12n };
  expect(withRounding(dear, { a: 10n ** 12n, b: 10n ** 6n }).a).toBe(10n ** 12n + 1n);
});
