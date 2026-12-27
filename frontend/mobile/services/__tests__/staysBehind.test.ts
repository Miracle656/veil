/** What would be left behind when the spending account changes. Not knowing counts as something. */
const mockYield = jest.fn();
const mockBefore = jest.fn();
const mockTrader = jest.fn();
const mockDeposits = jest.fn();
jest.mock('../yield', () => ({ readYield: () => mockYield() }));
jest.mock('../lentBefore', () => ({ readLentBefore: () => mockBefore() }));
jest.mock('../perps', () => ({ readTrader: () => mockTrader() }));
jest.mock('../deposits', () => ({ keptDeposits: () => mockDeposits() }));
const mockWait = jest.fn();
jest.mock('../moneyLink', () => ({ linksWait: (...a: unknown[]) => mockWait(...a) }));
let mockName = 'testnet';
const mockPooled = jest.fn();
jest.mock('../../lib/soroswapLpPositions', () => ({ holdsSoroswapShares: (owner: string) => mockPooled(owner) }));
jest.mock('../read', () => ({ ready: async () => ({ name: mockName }), spendingAccount: async () => 'GME' }));

import { whatStaysBehind } from '../staysBehind';

beforeEach(() => {
  mockName = 'testnet';
  mockYield.mockReset().mockResolvedValue({ places: [{ held: 0n }, { held: 0n }], half: null });
  mockBefore.mockReset().mockResolvedValue({ lent: [], unread: [] });
  mockTrader.mockReset().mockResolvedValue({ positions: [], unread: [], waiting: null });
  mockPooled.mockReset().mockResolvedValue(false);
  mockDeposits.mockReset().mockResolvedValue({ addresses: [] });
  mockWait.mockReset().mockResolvedValue(false);
});

it('nothing', async () => expect(await whatStaysBehind()).toBeNull());

it('money that is lent out, in Yield or from the old Earn tab', async () => {
  mockYield.mockResolvedValueOnce({ places: [{ held: 5n }, { held: null }], half: null });
  expect(await whatStaysBehind()).toBe('lent-out');
  mockBefore.mockResolvedValueOnce({ lent: [{ code: 'XLM', held: 200_000_011n }], unread: [] });
  expect(await whatStaysBehind()).toBe('lent-out');
});

it('a position, a trade in doubt, and deposit addresses', async () => {
  mockTrader.mockResolvedValueOnce({ positions: [{}], unread: [], waiting: null });
  expect(await whatStaysBehind()).toBe('open-position');
  mockTrader.mockResolvedValueOnce({ positions: [], unread: [], waiting: {} });
  expect(await whatStaysBehind()).toBe('open-position');
  mockDeposits.mockResolvedValueOnce({ addresses: [{}] });
  expect(await whatStaysBehind()).toBe('deposit-addresses');
});

it('a share in a Soroswap pool of this account, on either network', async () => {
  for (const network of ['testnet', 'mainnet']) {
    mockName = network;
    mockPooled.mockResolvedValueOnce(true);
    expect(await whatStaysBehind()).toBe('soroswap-shares');
    expect(mockPooled).toHaveBeenLastCalledWith('GME');
    mockPooled.mockRejectedValueOnce(new Error('no answer'));
    expect(await whatStaysBehind()).toBe('not-read');
  }
});

it('money that waits in a link, on either network', async () => {
  for (const network of ['testnet', 'mainnet']) {
    mockName = network;
    mockWait.mockResolvedValueOnce(true);
    expect(await whatStaysBehind()).toBe('money-links');
    expect(mockWait).toHaveBeenLastCalledWith(network, 'GME');
    mockWait.mockRejectedValueOnce(new Error('no answer'));
    expect(await whatStaysBehind()).toBe('not-read');
  }
});

it('what did not answer is not nothing', async () => {
  mockYield.mockResolvedValueOnce({ places: [{ held: null }], half: null });
  expect(await whatStaysBehind()).toBe('not-read');
  mockBefore.mockResolvedValueOnce({ lent: [], unread: ['Fixed V2'] });
  expect(await whatStaysBehind()).toBe('not-read');
  mockTrader.mockRejectedValueOnce(new Error('no answer'));
  expect(await whatStaysBehind()).toBe('not-read');
});

it('on mainnet, where perps are closed, those are not asked, and deposit addresses keep the account as anywhere', async () => {
  mockName = 'mainnet';
  expect(await whatStaysBehind()).toBeNull();
  expect(mockTrader).not.toHaveBeenCalled();
  mockDeposits.mockResolvedValue({ addresses: [{}] });
  expect(await whatStaysBehind()).toBe('deposit-addresses');
});
