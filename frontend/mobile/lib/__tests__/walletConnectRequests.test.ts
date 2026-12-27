/** What an app that is connected may ask for, and on which session. */
import { StrKey } from '@stellar/stellar-sdk';

import type { WalletConnectRequest } from '../walletConnectHelpers';

process.env['EXPO_PUBLIC_WC_PROJECT_ID'] = 'x';
const mockAnswered = jest.fn(async (_: unknown) => undefined);
let mockSessions: Record<string, unknown> = {};
const mockHeard: Record<string, (event: unknown) => void> = {};
jest.mock('../polyfills', () => ({}));
jest.mock('@walletconnect/core', () => ({ Core: jest.fn() }));
jest.mock('@walletconnect/utils', () => ({ getSdkError: () => ({ code: 5000, message: 'User rejected.' }) }));
jest.mock('@reown/walletkit', () => ({
  WalletKit: { init: async () => ({ on: (event: string, heard: (event: unknown) => void) => (mockHeard[event] = heard), getActiveSessions: () => mockSessions, respondSessionRequest: (answer: unknown) => mockAnswered(answer) }) },
}));
jest.mock('expo-crypto', () => ({}));
const wallet = (fill: number) => StrKey.encodeContract(Buffer.alloc(32, fill));
let mockWallet = wallet(1);
jest.mock('../walletStore', () => ({ getSignerSecret: async () => null, getWalletAddress: async () => mockWallet }));

import { approveWalletConnectRequest, getPendingWalletConnectRequests, getWalletConnectClient, readWalletConnectRequest, rejectWalletConnectRequest } from '../walletConnect';
import { WALLET_CONNECT_METHODS } from '../walletConnectHelpers';

const session = (account = `stellar:testnet:${wallet(1)}`, expiry = Math.floor(Date.now() / 1000) + 600) => ({ topic: 't', expiry, namespaces: { stellar: { accounts: [account] } } });
const request = (method: string, more: Partial<WalletConnectRequest> = {}): WalletConnectRequest => ({ id: 7, topic: 't', method, params: { xdr: 'AAAA' }, chainId: 'stellar:testnet', raw: null, ...more });
beforeEach(() => {
  mockAnswered.mockClear();
  mockSessions = { t: session() };
  mockWallet = wallet(1);
});

it.each(['stellar_signAuthEntry', 'stellar_signMessage', 'eth_sign'])('%s: is not signed, and the app is told once', async (method) => {
  expect(WALLET_CONNECT_METHODS).not.toContain(method);
  await expect(readWalletConnectRequest(request(method))).rejects.toThrow(`Veil does not sign this kind of request: ${method}`);
  await expect(approveWalletConnectRequest(request(method), 'x')).rejects.toThrow('Veil does not sign this kind of request');
  expect(mockAnswered.mock.calls).toEqual([[{ topic: 't', response: { id: 7, jsonrpc: '2.0', error: { code: 10001, message: `Veil does not sign this kind of request: ${method}` } } }]]);
});

it('a question for the address signs nothing', async () => {
  expect(await readWalletConnectRequest(request('stellar_getAddress'))).toEqual({ is: 'question' });
  await approveWalletConnectRequest(request('stellar_getAddress'));
  expect(mockAnswered).toHaveBeenCalledWith({ topic: 't', response: { id: 7, jsonrpc: '2.0', result: { address: wallet(1) } } });
});

it.each([
  ['has ended', () => (mockSessions = {}), {}, 'This dApp connection has ended.'],
  ['ran out', () => (mockSessions = { t: session(undefined, 1) }), {}, 'This dApp connection has ended.'],
  ['asks for the other network', () => undefined, { chainId: 'stellar:pubnet' }, 'This wallet is on stellar:testnet; the request was for stellar:pubnet.'],
  ['was made on the other network', () => (mockSessions = { t: session(`stellar:pubnet:${wallet(1)}`) }), {}, 'This dApp was connected on stellar:pubnet, not stellar:testnet.'],
  ['was made for another wallet', () => (mockWallet = wallet(2)), {}, 'This dApp was connected to another wallet.'],
])('a request on a connection that %s is neither read nor signed', async (_what, arrange, more, says) => {
  arrange();
  await expect(readWalletConnectRequest(request('stellar_signXDR', more))).rejects.toThrow(says);
  await expect(approveWalletConnectRequest(request('stellar_signXDR', more), 'x')).rejects.toThrow(says);
});

it('a request is read first, then signed', async () => {
  await expect(approveWalletConnectRequest(request('stellar_signXDR'))).rejects.toThrow('nothing was signed');
});

it.each([
  ['has ended', 'Missing or invalid. Record was recently deleted - pendingRequest: 7'],
  ['cannot be answered without the internet', 'No internet connection detected. Please restart your network and try again.'],
])('a no takes a request away that %s', async (_what, says) => {
  await getWalletConnectClient();
  mockHeard.session_request({ id: 7, topic: 't', params: { chainId: 'stellar:testnet', request: { method: 'stellar_signXDR', params: { xdr: 'AAAA' } } } });
  expect(getPendingWalletConnectRequests()).toHaveLength(1);
  mockAnswered.mockRejectedValueOnce(new Error(says));
  await rejectWalletConnectRequest(getPendingWalletConnectRequests()[0]);
  expect(mockAnswered).toHaveBeenCalledWith(expect.objectContaining({ topic: 't', response: expect.objectContaining({ id: 7, error: expect.anything() }) }));
  expect(getPendingWalletConnectRequests()).toEqual([]);
});
