import { act, draw, wordsOf } from '../../kit/testing';

import type { LpPosition } from '../../../lib/soroswapLpPositions';
import { Shares } from '../Shares';

const mockLoad = jest.fn();
jest.mock('../../../lib/soroswapLpPositions', () => ({ loadSoroswapLpPositions: (address: string) => mockLoad(address) }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'mainnet' }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../../TokenIcon', () => ({ TokenIcon: () => null }));

const position: LpPosition = { pairId: 'P', tokenA: 'XLM', tokenB: 'USDC', tokenAVerified: true, tokenBVerified: true, hasUnverifiedToken: false, lpBalance: '10', ownershipPercent: '1', underlyingA: '1234.5000000', underlyingB: '12.0000000', usd: 1 };
const show = async (hidden = false) => {
  const tree = draw(<Shares address="C" hidden={hidden} />);
  await act(async () => undefined);
  return wordsOf(tree);
};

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
