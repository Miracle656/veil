/** A payment to an address that was paid a moment ago. One whose answer got lost: Send asks what became of it, and pays that address again once that is known. */
import { Keypair } from '@stellar/stellar-sdk';

const mockKey = Keypair.random();
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockKey.publicKey() }));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => null, getSignerSecret: async () => mockKey.secret(), getPasskeyId: async () => 'AAAA' }));
jest.mock('../../lib/passkey', () => ({ requirePasskey: async () => {}, assertWithPrf: jest.fn() }));

import { hydrateNetwork } from '../../lib/network';
import { inDoubt, rememberPaid, settlePaid, type PaidDeposit } from '../../shared/lib/depositsPaid';
import { deviceStore } from '../../shared/lib/deviceStore';
import { TX_VALID_SECONDS } from '../../shared/lib/txValidity';
import { quoteSend, settleSend, type Held, type SendNow } from '../send';
import { catchAll } from '../testing/http';

const other = Keypair.random().publicKey();
const HASH = 'ab'.repeat(32);
const xlm: Held = { code: 'XLM', issuer: null, name: '', usd: null, account: 1_000_000_000n, spending: 900_000_000n, wallet: 0n };
const now: SendNow = { network: 'testnet', account: mockKey.publicKey(), coins: [xlm], lines: [], wallet: null, walletShut: null, walletRead: true, fee: 100n, callRoom: 0n };
const quote = () => quoteSend({ now, coin: xlm, typed: '4', to: { address: other, kind: 'account', name: null, request: null, behind: null }, memo: null });
const line = { asset_type: 'native', balance: '50.0000000', limit: '', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' };

const seconds = () => Math.floor(Date.now() / 1000);
/** `node`: what a node of the network says of the transaction. `kept`: what Horizon has of it. */
let node: string | null;
let kept: boolean | 'silent' | null;
let stop: () => void;
beforeAll(() => hydrateNetwork());
beforeEach(() => {
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  stop = catchAll(async ({ url, body }) => {
    if (url.includes('/transactions/')) {
      if (kept === 'silent') return { status: 504, body: '{}' };
      return kept === null ? { status: 404, body: '{"status":404,"title":"Resource Missing"}' } : { status: 200, body: JSON.stringify({ hash: HASH, successful: kept }) };
    }
    if (url.includes('/accounts/')) return { status: 200, body: JSON.stringify({ id: other, account_id: other, sequence: '1', balances: [line], signers: [], thresholds: {}, flags: {}, data: {}, data_attr: {}, subentry_count: 0 }) };
    const asked = JSON.parse(body ?? '{}') as { id?: number; method?: string };
    if (asked.method === 'getTransaction' && node) return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: { status: node, latestLedgerCloseTime: String(seconds()) } }) };
    return { status: 504, body: '{}' };
  });
});
afterEach(() => stop());
const sentAt = (ago: number) => rememberPaid({ network: 'testnet', address: other, asset: 'XLM', amount: 40_000_000n, hash: HASH, until: seconds() - ago + 180 });

it('one that went through lets the next one go, and says so', async () => {
  [node, kept] = ['SUCCESS', true];
  sentAt(200);
  expect(await quote()).toMatchObject({ ok: true, quote: { note: expect.stringContaining('4 XLM') } });
  expect(inDoubt(other, 'testnet')).toBeNull();
});

it('one that never went in lets the next one go', async () => {
  [node, kept] = ['NOT_FOUND', null];
  sentAt(400);
  expect(await quote()).toMatchObject({ ok: true, quote: { note: null } });
});

it('one that may still go in holds it back', async () => {
  [node, kept] = ['NOT_FOUND', null];
  sentAt(20);
  expect(await quote()).toMatchObject({ ok: false, why: expect.stringContaining('not confirmed yet') });
  node = null;
  expect(await quote()).toMatchObject({ ok: false });
  expect(inDoubt(other, 'testnet')).not.toBeNull();
});

describe('one that is known to have gone through', () => {
  const said = (sum: string) => `Your payment of ${sum} to this address a moment ago went through. This is another one.`;
  /** `ago`: the seconds since it was sent. */
  const paid = (ago: number, { hash = HASH, is = 'landed', ...more }: Partial<Pick<PaidDeposit, 'network' | 'address' | 'asset' | 'amount' | 'hash' | 'is'>> = {}) => {
    rememberPaid({ network: 'testnet', address: other, asset: 'XLM', amount: 40_000_000n, hash, until: seconds() - ago + TX_VALID_SECONDS, ...more });
    if (is !== 'sent') settlePaid(hash, is);
  };
  const noteOf = async (address = other, name: string | null = null) => {
    const quoted = await quoteSend({ now, coin: xlm, typed: '4', to: { address, kind: 'account', name, request: null, behind: null }, memo: null });
    return quoted.ok ? quoted.quote.note : quoted;
  };

  it('is said for a quarter of an hour, also when the address is paid by its name', async () => {
    paid(14 * 60);
    expect(await noteOf()).toBe(said('4 XLM'));
    expect(await noteOf(other, 'ada*bank.example')).toBe(said('4 XLM'));
  });
  it('is not said after that', async () => {
    paid(16 * 60);
    expect(await noteOf()).toBeNull();
  });
  it('is the newest one, to this address, on this network', async () => {
    paid(600, { hash: '1'.repeat(64) });
    paid(300, { hash: '2'.repeat(64), amount: 12_345_000_000n, asset: 'USDC' });
    paid(200, { hash: '3'.repeat(64), amount: 10_000_000n, is: 'gone' });
    paid(100, { hash: '4'.repeat(64), amount: 20_000_000n, network: 'mainnet' });
    paid(10, { hash: '5'.repeat(64), amount: 30_000_000n, address: Keypair.random().publicKey() });
    expect(await noteOf()).toBe(said('1,234.5 USDC'));
  });
  it('is said for the one that was in doubt until now, before an older one', async () => {
    [node, kept] = ['SUCCESS', true];
    paid(300, { hash: '1'.repeat(64), amount: 70_000_000n });
    paid(200, { is: 'sent' });
    expect(await noteOf()).toBe(said('4 XLM'));
  });
  it('is not said when one pays oneself', async () => {
    paid(60, { address: now.account });
    expect(await noteOf(now.account)).toBe('This address is your own. The money goes out and comes straight back, so only the network fee is spent.');
  });
});

it('an old one that the nodes have forgotten is looked up where it is kept, and is not called lost when it arrived', async () => {
  node = 'NOT_FOUND';
  kept = true;
  expect(await settleSend({ network: 'testnet' }, HASH, seconds() - 3 * 86_400)).toBe('went-through');
  kept = false;
  expect(await settleSend({ network: 'testnet' }, HASH, seconds() - 3 * 86_400)).toBe('did-not');
  kept = 'silent';
  expect(await settleSend({ network: 'testnet' }, HASH, seconds() - 3 * 86_400)).toBeNull();
});
