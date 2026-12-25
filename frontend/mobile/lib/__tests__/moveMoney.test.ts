/** Money moved from the wallet to the spending account: done when it is there, though the move itself cost a little of it. */
const mockXlm = jest.fn();
const mockMoves = jest.fn();
jest.mock('../contractSpend', () => ({ getFeePayerXlm: () => mockXlm(), sendAssetFromContract: (...args: unknown[]) => mockMoves(...args) }));
jest.mock('../activity', () => ({ getFeePayerAddress: async () => 'G', fetchContractAssetBalance: async () => 100 }));
jest.mock('../walletStore', () => ({ getWalletAddress: async () => 'CWALLET' }));
jest.mock('../deployWallet', () => ({ deployWalletIfNeeded: async () => undefined }));
jest.mock('../enableUsdc', () => ({ enableUsdc: jest.fn() }));

import { fundDeposit } from '../earnFunding';

const holds = (spendable: number) => ({ balance: spendable + 1.05, reserve: 1, spendable, subentries: 0 });
beforeEach(() => {
  mockXlm.mockReset();
  mockMoves.mockReset().mockResolvedValue('ab');
});

it('is done as soon as the money is there, less the fee of moving it', async () => {
  // Horizon is a moment behind at first.
  mockXlm.mockResolvedValueOnce(holds(10)).mockResolvedValueOnce(holds(9.998)).mockResolvedValue(holds(29.998));
  const at = Date.now();
  expect(await fundDeposit({ code: 'XLM', amount: 30, deploy: jest.fn() as never })).toBe('ab');
  expect(mockMoves).toHaveBeenCalledWith('CWALLET', 'G', '20.0000000', undefined);
  expect(Date.now() - at).toBeLessThan(5_000);
}, 30_000);

it('needs nothing moved when there is enough', async () => {
  mockXlm.mockResolvedValue(holds(40));
  expect(await fundDeposit({ code: 'XLM', amount: 30, deploy: jest.fn() as never })).toBeNull();
  expect(mockMoves).not.toHaveBeenCalled();
});
