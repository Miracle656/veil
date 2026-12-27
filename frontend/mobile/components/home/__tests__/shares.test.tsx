import { act, draw, wordsOf } from '../../kit/testing';

import type { LpPosition } from '../../../lib/soroswapLpPositions';
import type { Pool } from '../../../shared/lib/pools/list';
import { Shares } from '../Shares';

const mockLoad = jest.fn();
jest.mock('../../../lib/soroswapLpPositions', () => ({ loadSoroswapLpPositions: (address: string) => mockLoad(address) }));
const mockPool = jest.fn();
jest.mock('../../../services/home', () => ({ readPool: (id: string) => mockPool(id) }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'mainnet' }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../../TokenIcon', () => ({ TokenIcon: () => null }));

const position: LpPosition = { pairId: 'P', tokenA: 'XLM', tokenB: 'USDC', tokenAVerified: true, tokenBVerified: true, hasUnverifiedToken: false, lpBalance: '10', ownershipPercent: '1', underlyingA: '1234.5000000', underlyingB: '12.0000000', usd: 1 };
const show = async (hidden = false, pooled: Record<string, bigint> = {}) => {
  const tree = draw(<Shares address="C" pooled={pooled} hidden={hidden} />);
  await act(async () => undefined);
  const words = wordsOf(tree);
  act(() => tree.unmount());
  return words;
};

/** One of Stellar's own: 0.2 shares of it give back 0.99999995 XLM and 0.11569995 USDC, and the network keeps the rest of the last unit. */
const token = (code: string, verified = true) => ({ key: code, code, issuer: null, name: code, verified });
const stellar = (over: Partial<Pool> = {}): Pool => ({
  id: 'S',
  feeBp: 30,
  totalShares: 40_000_000_000_000n,
  a: { token: token('XLM'), reserve: 199_999_990_000_000n },
  b: { token: token('USDC'), reserve: 23_139_990_000_000n },
  ...over,
});
beforeEach(() => {
  jest.clearAllMocks();
  mockLoad.mockResolvedValue([]);
  mockPool.mockResolvedValue(stellar());
});
afterEach(() => jest.useRealTimers());

it('shows what is in a pool, and covers it with the eye', async () => {
  mockLoad.mockResolvedValue([position]);
  expect(await show()).toEqual(['1,234.5 XLM + 12 USDC', 'In a Soroswap pool']);
  expect((await show(true)).join(' ')).not.toMatch(/1,234/);
});

it('says when Veil does not know a token, and nothing when there is nothing or it was not read', async () => {
  mockLoad.mockResolvedValue([{ ...position, hasUnverifiedToken: true }]);
  expect((await show())[1]).toContain('not verified');
  mockLoad.mockResolvedValue([]);
  expect(await show()).toEqual([]);
  mockLoad.mockRejectedValue(new Error('rpc'));
  expect(await show()).toEqual([]);
});

it('shows what is in Stellar’s own pools in the same row, and covers it with the eye', async () => {
  mockLoad.mockResolvedValue([position]);
  expect(await show(false, { S: 2_000_000n })).toEqual(['1 XLM + 0.1157 USDC', 'In a Stellar pool', '1,234.5 XLM + 12 USDC', 'In a Soroswap pool']);
  mockLoad.mockResolvedValue([]);
  expect(await show(true, { S: 2_000_000n })).toEqual(['In a Stellar pool', 'XLM and USDC']);
});

it('keeps the digits of an amount that is less than four decimals can say', async () => {
  expect((await show(false, { S: 8n }))[0]).toBe('0.000004 XLM + 0.0000005 USDC');
});

it('says since when an amount is not updated, while the pool does not answer', async () => {
  jest.useFakeTimers({ now: new Date(2026, 0, 5, 17, 6) });
  const shown = (hidden: boolean) => <Shares address="C" pooled={{ S: 2_000_000n }} hidden={hidden} />;
  const tree = draw(shown(false));
  await act(async () => undefined);
  mockPool.mockRejectedValue(new Error('A pool could not be read just now.'));
  await act(async () => jest.advanceTimersByTimeAsync(60_000));
  expect(wordsOf(tree)).toEqual(['1 XLM + 0.1157 USDC', 'In a Stellar pool. Not updated since 5:06 PM']);
  tree.again(shown(true));
  expect(wordsOf(tree)).toEqual(['In a Stellar pool', 'XLM and USDC']);
  act(() => tree.unmount());
});

it('follows what the account holds without asking for the pool again', async () => {
  const tree = draw(<Shares address="C" pooled={{ S: 2_000_000n }} hidden={false} />);
  await act(async () => undefined);
  tree.again(<Shares address="C" pooled={{ S: 1_000_000n }} hidden={false} />);
  expect(wordsOf(tree)[0]).toBe('0.5 XLM + 0.0578 USDC');
  expect(mockPool.mock.calls).toEqual([['S']]);
  act(() => tree.unmount());
});

it('says when Veil does not know a token of one, and that there is one when it could not be read', async () => {
  mockPool.mockResolvedValue(stellar({ a: { token: token('XLM'), reserve: 200_000_000_000_000n }, b: { token: token('GOLD', false), reserve: 40_000_000_000_000n } }));
  expect(await show(false, { S: 10_000_000n })).toEqual(['5 XLM + 1 GOLD', 'In a Stellar pool. Veil has not verified both tokens']);
  mockPool.mockRejectedValue(new Error('A pool could not be read just now.'));
  expect(await show(false, { S: 10_000_000n })).toEqual(['In a Stellar pool', 'How much could not be read just now']);
});
