/** What Home shows as somebody's money: both places a wallet keeps it, all of it or none of it. */
import { Keypair, StrKey } from '@stellar/stellar-sdk';

import { getUsdcIssuer } from '../../shared/lib/network';
import { readHome, readPrices } from '../home';

const mockAccount = jest.fn();
const mockSac = jest.fn();
jest.mock('@stellar/stellar-sdk', () => {
  const sdk = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...sdk,
    Horizon: { ...sdk.Horizon, Server: jest.fn(() => ({ loadAccount: (id: string) => mockAccount(id) })) },
    rpc: { ...sdk.rpc, Server: jest.fn(() => ({ getSACBalance: (id: string, asset: { code: string }) => mockSac(id, asset.code) })) },
  };
});
let mockWallet: string | null;
let mockKey: string | null;
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => mockWallet }));
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockKey }));
const mockFetch = jest.fn();
jest.mock('../../shared/lib/onPhone', () => ({ fetch: (...asked: unknown[]) => mockFetch(...asked) }));

const contract = StrKey.encodeContract(Buffer.alloc(32, 3));
const line = (code: string, issuer: string, balance: string) => ({ asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer, balance });
const xlm = (balance: string) => ({ asset_type: 'native', balance });
const missing = Object.assign(new Error('Not Found'), { name: 'NotFoundError', response: { status: 404 } });

beforeEach(() => {
  jest.clearAllMocks();
  mockWallet = contract;
  mockKey = Keypair.random().publicKey();
  mockAccount.mockResolvedValue({ balances: [line('USDC', getUsdcIssuer(), '10.0000000'), xlm('9984.5000000')] });
  mockSac.mockImplementation(async (_id: string, code: string) => (code === 'USDC' ? { balanceEntry: { amount: '150000000' } } : {}));
});

it('adds what the contract holds to what the account holds, XLM first', async () => {
  const now = await readHome();
  expect(now?.held.map(({ code, units }) => [code, units])).toEqual([
    ['XLM', 99_845_000_000n],
    ['USDC', 250_000_000n],
  ]);
});

it('puts the dollars Veil knows before others of the same name', async () => {
  const other = Keypair.random().publicKey();
  mockSac.mockResolvedValue({});
  mockAccount.mockResolvedValue({ balances: [line('USDC', other, '1.0000000'), line('USDC', getUsdcIssuer(), '2.0000000'), xlm('5.0000000')] });
  expect((await readHome())?.held.map(({ issuer }) => issuer)).toEqual([null, getUsdcIssuer(), other]);
});

it('finds dollars in the contract of somebody whose account never had any', async () => {
  mockAccount.mockResolvedValue({ balances: [xlm('5.0000000')] });
  expect((await readHome())?.held.map(({ code, units }) => [code, units])).toEqual([['XLM', 50_000_000n], ['USDC', 150_000_000n]]);
  mockSac.mockResolvedValue({});
  expect((await readHome())?.held.map(({ code }) => code)).toEqual(['XLM']);
});

it('is a wallet with nothing when the network has never seen it, and not an error', async () => {
  mockAccount.mockRejectedValue(missing);
  mockSac.mockResolvedValue({});
  expect((await readHome())?.held).toEqual([{ code: 'XLM', issuer: null, units: 0n }]);
});

it('gives no sum at all when one of the two places does not answer, after asking twice', async () => {
  mockSac.mockRejectedValue(new Error('Network Error'));
  await expect(readHome()).rejects.toThrow();
  expect(mockSac.mock.calls.length).toBeGreaterThan(2);
  mockSac.mockResolvedValue({});
  mockAccount.mockRejectedValue(new Error('Network Error'));
  await expect(readHome()).rejects.toThrow();
});

it('asks no contract for a wallet that is only a key', async () => {
  mockWallet = mockKey;
  expect((await readHome())?.held.map(({ code }) => code)).toEqual(['XLM', 'USDC']);
  expect(mockSac).not.toHaveBeenCalled();
});

it('is nothing without a wallet', async () => {
  mockWallet = null;
  expect(await readHome()).toBeNull();
});

it('takes the price of XLM on the test network from the trades with real money, and none when they do not come', async () => {
  mockFetch.mockResolvedValue({ json: async () => ({ _embedded: { records: [{ timestamp: '1', avg: '0.1206', open: '0.12', high: '0.12', low: '0.12', close: '0.12', base_volume: '1', trade_count: '1' }] } }) });
  expect(await readPrices('testnet', [])).toEqual({ XLM: 0.1206 });
  expect(mockFetch.mock.calls[0][0]).toMatch(/^https:\/\/horizon\.stellar\.org\/trade_aggregations/);
  mockFetch.mockRejectedValue(new Error('offline'));
  expect(await readPrices('testnet', [])).toEqual({ XLM: null });
});
