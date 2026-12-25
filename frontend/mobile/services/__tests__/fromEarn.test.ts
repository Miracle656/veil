/** Who still has money where the old Earn tab put it is told, and nobody is asked about twice. */
const mockBefore = jest.fn();
const mockYield = jest.fn();
jest.mock('../lentBefore', () => ({ readLentBefore: () => mockBefore() }));
jest.mock('../yield', () => ({ readYield: () => mockYield() }));
jest.mock('../read', () => ({ ready: async () => ({ name: 'mainnet' }), spendingAccount: async () => 'GME' }));

import { deviceStore } from '../../shared/lib/deviceStore';
import { moneyFromEarn } from '../fromEarn';

const old = (held: bigint | null) => ({ places: [{ held: 5n, venue: { takeOutOnly: false } }, { held, venue: { takeOutOnly: true } }] });
beforeEach(() => {
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  mockBefore.mockReset().mockResolvedValue({ lent: [], unread: [] });
  mockYield.mockReset().mockResolvedValue(old(0n));
});

it('says so for XLM and for USDC in the old pool', async () => {
  mockBefore.mockResolvedValueOnce({ lent: [{ code: 'XLM' }], unread: [] });
  expect(await moneyFromEarn()).toBe(true);
  mockYield.mockResolvedValueOnce(old(4n));
  expect(await moneyFromEarn()).toBe(true);
});

it('asks no more after a clear no, and again after none', async () => {
  mockYield.mockResolvedValueOnce(old(null));
  expect(await moneyFromEarn()).toBe(false);
  mockBefore.mockResolvedValueOnce({ lent: [], unread: ['Fixed V2'] });
  expect(await moneyFromEarn()).toBe(false);
  expect(await moneyFromEarn()).toBe(false);
  expect(mockYield).toHaveBeenCalledTimes(3);
  expect(await moneyFromEarn()).toBe(false);
  expect(mockYield).toHaveBeenCalledTimes(3);
});
