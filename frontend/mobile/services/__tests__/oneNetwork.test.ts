/**
 * A payment made for one network never reaches the other: not when the app has
 * changed since it was shown, not when somebody changes it on the way, and nothing
 * that is written down about one is read on the other.
 */
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
const mockPrompt = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt() }));

import { NETWORK_HELD_MESSAGE, clearNetworkOverride, getNetworkName, hydrateNetwork, setNetwork } from '../../lib/network';
import { encodeSpendingAddress } from '../../shared/lib/spendingAddress';
import { deviceStore } from '../../shared/lib/deviceStore';
import { OTHER_NETWORK } from '../act';
import * as deposits from '../deposits';
import { moveFromWallet } from '../money';
import { closed } from '../open';
import * as perps from '../perps';
import * as pools from '../pools';
import { catchAll, type Asked } from '../testing/http';
import * as lending from '../yield';

// The same key on both networks.
const me = Keypair.random();
const them = Keypair.random();
const ticket = { network: 'testnet' as const, account: me.publicKey() };
const M = encodeSpendingAddress(them.publicKey(), '42');

let asked: Asked[];
let release = () => {};
const account = (id: string) => ({
  id,
  account_id: id,
  sequence: '100',
  subentry_count: 0,
  num_sponsoring: 0,
  num_sponsored: 0,
  thresholds: {},
  flags: {},
  signers: [],
  data_attr: {},
  balances: [{ asset_type: 'native', balance: '50.0000000', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' }],
  _links: {},
});
/** What each network's Horizon and RPC say. `null` is no answer. */
let onAsk: ((question: Asked) => void) | null;
const answer = async (question: Asked) => {
  asked.push(question);
  onAsk?.(question);
  const { url, method } = question;
  if (method === 'POST' && url.endsWith('/transactions')) {
    const envelope = new URLSearchParams(question.body ?? '').get('tx') ?? '';
    return { status: 200, body: JSON.stringify({ hash: new Transaction(envelope, Networks.TESTNET).hash().toString('hex'), successful: true }) };
  }
  const id = /\/accounts\/(G[A-Z0-9]{55})/.exec(url)?.[1];
  if (id) return { status: 200, body: JSON.stringify(account(id)) };
  if (url.includes('/ledgers')) return { status: 200, body: JSON.stringify({ _embedded: { records: [{ closed_at: new Date().toISOString(), sequence: 9 }] } }) };
  return { status: 200, body: JSON.stringify({ _embedded: { records: [] } }) };
};

beforeEach(async () => {
  asked = [];
  onAsk = null;
  mockPrompt.mockReset().mockResolvedValue(undefined);
  mockSecure.clear();
  for (const suffix of ['', '_mainnet']) mockSecure.set(`veil_signer_secret${suffix}`, me.secret());
  await hydrateNetwork();
  await clearNetworkOverride();
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  release = catchAll(answer);
});
afterEach(() => release());

const hosts = () => [...new Set(asked.map(({ url }) => new URL(url).host))];

async function quoted(): Promise<deposits.PayQuote> {
  const read = await deposits.readPayable(M);
  if (!read?.ok) throw new Error('not read');
  const quote = await deposits.quotePay({ request: read.request, asset: { code: 'XLM', issuer: null }, typed: '3' });
  if (!quote.ok) throw new Error(quote.why);
  return quote.quote;
}

it('pays on the network it was shown for, and holds it until the payment has ended', async () => {
  const quote = await quoted();
  const tried: unknown[] = [];
  // At every question on the way, and while the passkey is asked for, the app is told to change network.
  const change = () => void tried.push(setNetwork('mainnet').catch((error: Error) => error.message));
  onAsk = change;
  mockPrompt.mockImplementation(async () => change());
  const ended = await deposits.pay(quote, () => {});
  expect(ended).toMatchObject({ is: 'sent', network: 'testnet' });
  const said = await Promise.all(tried);
  expect(said.length).toBeGreaterThan(3);
  expect(new Set(said)).toEqual(new Set([NETWORK_HELD_MESSAGE]));
  expect(hosts()).toEqual(['horizon-testnet.stellar.org']);

  const envelope = new URLSearchParams(asked.find(({ method }) => method === 'POST')!.body!).get('tx')!;
  const signature = new Transaction(envelope, Networks.TESTNET).signatures[0].signature();
  expect(me.verify(new Transaction(envelope, Networks.TESTNET).hash(), signature)).toBe(true);
  // On mainnet the same bytes are signed by nobody.
  expect(me.verify(new Transaction(envelope, Networks.PUBLIC).hash(), signature)).toBe(false);
});

it('sends nothing when the app is on the other network by the time the button is pressed', async () => {
  const quote = await quoted();
  await setNetwork('mainnet');
  asked.length = 0;
  const place = { kind: 'pool' as const, id: 'C', asset: 'C' };
  const half = { fromName: 'A', to: place, toName: 'B', amount: 1n, withdrawHash: '', first: null, error: '', sent: null };
  const nothing = () => {};
  const every: (() => Promise<{ is: string }>)[] = [
    () => deposits.pay(quote, nothing),
    () => perps.openPosition({ ...ticket, info: perps.PERPS_MARKETS[0], side: 'long', leverage: 2, margin: 10_000_000n, preview: {} as never }, nothing),
    () => perps.closePosition({ info: perps.PERPS_MARKETS[0], pair: 'XLM-USD', id: 1n } as never, ticket, nothing),
    () => perps.getUsdcForPerps(ticket, nothing),
    () => pools.putIn({ ...ticket, pool: {} } as never, nothing),
    () => pools.takeOut({ ...ticket, pool: {}, shares: 'all' } as never, nothing),
    () => lending.putIn({ ...ticket, place, amount: 1n } as never, nothing),
    () => lending.takeOut(ticket, place, nothing),
    () => lending.move(ticket, place, { ...place, id: 'D' }, nothing),
    () => lending.finishMove(ticket, half, null, nothing),
    () => lending.getTestMoney(ticket, { least: null }, nothing),
    () => moveFromWallet(ticket, { coin: 'XLM', needs: 1n, deploy: jest.fn() }, nothing),
  ];
  const ends = [];
  for (const start of every) ends.push(await start());
  expect(ends).toEqual(ends.map(() => ({ is: 'refused', message: OTHER_NETWORK })));
  expect(asked).toEqual([]);
  expect(mockPrompt).not.toHaveBeenCalled();
});

it('does nothing on mainnet that the app has closed there, though a ticket says mainnet', async () => {
  const quote = await quoted();
  await setNetwork('mainnet');
  asked.length = 0;
  const there = { ...ticket, network: 'mainnet' as const };
  const place = { kind: 'pool' as const, id: 'C', asset: 'C' };
  expect(await deposits.pay({ ...quote, network: 'mainnet' }, () => {})).toEqual({ is: 'refused', message: closed('pay-numbered', 'mainnet') });
  expect(await pools.putIn({ ...there, pool: {}, most: {} } as never, () => {})).toEqual({ is: 'refused', message: closed('pools-put-in', 'mainnet') });
  expect(await lending.putIn({ ...there, place, amount: 1n } as never, () => {})).toEqual({ is: 'refused', message: closed('yield-put-in', 'mainnet') });
  expect(await perps.getUsdcForPerps(there, () => {})).toEqual({ is: 'refused', message: closed('perps', 'mainnet') });
  await expect(perps.readMarkets()).rejects.toThrow(closed('perps', 'mainnet')!);
  expect(await deposits.makeAddress({ name: 'Ada' })).toEqual({ ok: false, why: closed('deposits', 'mainnet') });
  expect(asked).toEqual([]);
});

it('writes nothing of one network under the other, when it changes while a list is read', async () => {
  const made = await deposits.makeAddress({ name: 'Ada' });
  expect(made).toMatchObject({ ok: true });
  let change: Promise<boolean> | null = null;
  onAsk = () => {
    change ??= setNetwork('mainnet');
  };
  await deposits.readDepositsNow().catch(() => null);
  await change;
  expect(getNetworkName()).toBe('mainnet');
  expect(deviceStore.keys().filter((key) => key.includes('mainnet'))).toEqual([]);
  expect((await deposits.keptDeposits())!.addresses).toEqual([]);
});

