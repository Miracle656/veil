/** Dollars from Base with real money, on stand-ins: what Veil's server is asked, and what is said of its answers. */
import { StrKey } from '@stellar/stellar-sdk';

const mockMe = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const mockWallet = StrKey.encodeContract(Buffer.alloc(32, 3));
const mockKey = `04${'ab'.repeat(64)}`;
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockMe }));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => mockWallet, getPasskeyPublicKey: async () => mockKey, getSignerSecret: async () => null, readSignerSecret: async () => null }));
jest.mock('../../lib/passkey', () => ({ requirePasskey: async () => {}, assertWithPrf: jest.fn() }));

import { setNetwork } from '../../lib/network';
import { USDC_MAINNET_ISSUER } from '../../shared/lib/assets';
import { deviceStore } from '../../shared/lib/deviceStore';
import { bringIn, findSent, readRoutes, type Bringing } from '../crossChain';
import { closed } from '../open';
import { catchAll } from '../testing/http';

const HASH = `0x${'7349296e'.repeat(8)}`;
const one = { domain: 6, hash: HASH };
let line: Record<string, unknown> | null;
let answers: { status: number; body: Record<string, unknown> }[];
let info: { status: number; body: unknown };
let asked: Record<string, unknown>[];
let stop: () => void;

beforeEach(async () => {
  await setNetwork('mainnet');
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  line = { asset_code: 'USDC', asset_issuer: USDC_MAINNET_ISSUER, balance: '1.0000000', limit: '900.0000000', is_authorized: true };
  answers = [];
  asked = [];
  info = { status: 200, body: { relayer: 'G', network: 'mainnet', sources: [{ name: 'Base', domain: 6, fastFeeBps: 1.3 }] } };
  stop = catchAll(async ({ method, url, body }) => {
    if (url.includes('/api/cctp/deliver')) {
      expect(url).toBe('https://app.useveilapp.xyz/api/cctp/deliver?network=mainnet');
      if (method === 'GET') return { status: info.status, body: JSON.stringify(info.body) };
      asked.push(JSON.parse(body!) as Record<string, unknown>);
      const { status, body: said } = answers.shift()!;
      return { status, body: JSON.stringify(said) };
    }
    if (url.includes(`/accounts/${mockMe}`)) return line ? { status: 200, body: JSON.stringify({ balances: [line, { asset_type: 'native', balance: '5' }] }) } : { status: 404, body: '{}' };
    throw new Error(`Nobody should ask ${method} ${url}`);
  });
});
afterEach(async () => {
  stop();
  await setNetwork('testnet');
});

const refusal = (code: string, error: string, recipient: string) => ({ status: 422, body: { error, code, recipient } });
const delivered = (to: string) => ({ status: 200, body: { status: 'delivered', hash: 'ab', recipient: to, amount: '4.99' } });

it('is open, from the chains that Veil’s server has open and no others', async () => {
  expect(closed('other-chain', 'mainnet')).toBeNull();
  const now = await readRoutes();
  expect(now.routes.map(({ chain }) => chain.name)).toEqual(['Base']);
  expect(now).toMatchObject({ why: null, lands: { address: mockMe, kind: 'spending' }, limits: { least: '1', most: '100' } });
});

it('says what the spending account needs before dollars can land there', async () => {
  line = null;
  expect((await readRoutes()).lands).toMatchObject({ kind: 'wallet', needs: 'no-account' });
  line = { asset_code: 'USDC', asset_issuer: mockMe, balance: '1', limit: '900', is_authorized: true };
  expect((await readRoutes()).lands).toMatchObject({ kind: 'wallet', needs: 'usdc-off' });
  line = { asset_code: 'USDC', asset_issuer: USDC_MAINNET_ISSUER, balance: '1', limit: '50', is_authorized: true };
  expect((await readRoutes()).lands).toMatchObject({ kind: 'wallet', needs: 'usdc-full' });
});

it('tells a server that is closed from one that was not reached', async () => {
  info = { status: 503, body: { code: 'closed' } };
  expect(await readRoutes()).toMatchObject({ routes: [], why: expect.stringContaining('not bringing transfers in just now') });
  info = { status: 500, body: {} };
  await expect(readRoutes()).rejects.toThrow('could not reach its server');
});

it('asks for one to the spending account once more with the wallet it goes with, as the server wants it', async () => {
  answers = [refusal('recipient-refused', 'Veil delivers to a spending account only when its wallet asks.', mockMe), delivered(mockMe)];
  expect(await bringIn(one, () => {})).toMatchObject({ is: 'arrived', now: true, usdc: '4.99', mine: true });
  expect(asked).toEqual([
    { sourceDomain: 6, transactionHash: HASH },
    { sourceDomain: 6, transactionHash: HASH, wallet: mockWallet, walletKey: mockKey },
  ]);
});

it('never names this wallet for a transfer that is somebody else’s', async () => {
  const theirs = StrKey.encodeContract(Buffer.alloc(32, 8));
  answers = [refusal('recipient-refused', 'This address is not a Veil wallet.', theirs)];
  expect(await bringIn(one, () => {})).toMatchObject({ is: 'refused', message: expect.stringContaining(`The transfer is for ${theirs.slice(0, 4)}`) });
  expect(asked).toHaveLength(1);
});

it('keeps one that the spending account cannot take yet, with the reason', async () => {
  answers = [refusal('recipient-refused', 'Its wallet has to ask.', mockMe), refusal('usdc-off', 'This spending account does not take USDC. Turn USDC on in Assets: 0.5 XLM is set aside for it.', mockMe)];
  expect(await bringIn(one, () => {})).toMatchObject({ is: 'refused', message: expect.stringContaining('Turn USDC on') });
  expect((await readRoutes()).unfinished).toEqual([one]);
});

it('says that it is on its way while Circle has not attested it', async () => {
  answers = [{ status: 202, body: { status: 'waiting', detail: 'Circle has not seen it yet.' } }, delivered(mockWallet), delivered(mockWallet)];
  const told: Bringing[] = [];
  expect(await bringIn(one, (how) => told.push(how))).toMatchObject({ is: 'arrived', mine: true, to: mockWallet });
  expect(told).toContainEqual({ is: 'waiting', detail: 'Circle has not seen it yet.' });
});

it('looks for what an account sent, on the chain itself, and says when that did not answer', async () => {
  stop();
  const account = `0x${'12'.repeat(20)}`;
  stop = catchAll(async ({ url, body }) => {
    expect(url).toBe('https://base-rpc.publicnode.com');
    const { method, params } = JSON.parse(body!) as { method: string; params: unknown[] };
    const at = params?.[0] === 'latest' ? 1_000_000 : parseInt(String(params?.[0]), 16);
    const result = method === 'eth_chainId' ? '0x2105' : method === 'eth_getBlockByNumber' ? { number: `0x${at.toString(16)}`, timestamp: `0x${(1_766_700_000 + at * 2).toString(16)}` } : [];
    return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result }) };
  });
  expect(await findSent(6, account)).toMatchObject({ found: [], all: true });
  stop();
  stop = catchAll(async () => ({ status: 503, body: '{}' }));
  await expect(findSent(6, account)).rejects.toThrow('Base did not answer');
});
