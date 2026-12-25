/** A money link whose answer got lost: its key is not lost with it, and no second one is made before the first is known. */
import { Keypair, Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

const mockKey = Keypair.random();
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockKey.publicKey() }));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => null, getSignerSecret: async () => mockKey.secret(), getPasskeyId: async () => 'AAAA' }));
jest.mock('../../lib/passkey', () => ({ requirePasskey: async () => {}, assertWithPrf: jest.fn() }));
const mockSafe = new Map<string, string>();
let mockSafeWrites = true;
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockSafe.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    if (!mockSafeWrites) throw new Error('Keystore');
    mockSafe.set(key, value);
  },
  deleteItemAsync: async (key: string) => void mockSafe.delete(key),
}));

import { hydrateNetwork } from '../../lib/network';
import { resetClaimLinkIdempotencyForTests } from '../../lib/sendClaimLink';
import { deviceStore } from '../../shared/lib/deviceStore';
import * as links from '../moneyLink';
import { catchAll } from '../testing/http';

const order = (id: string): links.LinkOrder => ({ network: 'testnet', account: mockKey.publicKey(), id, asset: { code: 'XLM', issuer: null }, amount: 70_000_000n, note: '', seconds: 604_800 });
const line = { asset_type: 'native', balance: '50.0000000', limit: '', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' };
const seconds = () => Math.floor(Date.now() / 1000);

let posted: Transaction[];
/** What Horizon says when one is sent, and what a node says when one is looked up. */
let answer: number;
let node: string | null;
/** What Horizon has: the link's money, and the transaction that made it. */
let [inIt, known]: [number, boolean] = [504, false];
let stop: () => void;
beforeAll(() => hydrateNetwork());
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  resetClaimLinkIdempotencyForTests();
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  mockSafe.clear();
  mockSafeWrites = true;
  posted = [];
  [answer, node] = [504, null];
  [inIt, known] = [504, false];
  stop = catchAll(async ({ method, url, body }) => {
    if (method === 'POST' && url.endsWith('/transactions')) {
      const tx = TransactionBuilder.fromXDR(new URLSearchParams(body ?? '').get('tx')!, Networks.TESTNET) as Transaction;
      posted.push(tx);
      return { status: answer, body: answer === 200 ? JSON.stringify({ hash: tx.hash().toString('hex') }) : '{"extras":{"result_codes":{"transaction":"tx_insufficient_balance"}}}' };
    }
    if (url.includes('/claimable_balances/')) return { status: inIt, body: inIt === 200 ? '{"id":"x"}' : `{"status":${inIt},"title":"Resource Missing"}` };
    if (known && url.includes('/transactions/')) return { status: 200, body: '{"hash":"x"}' };
    if (url.includes('/transactions/')) return { status: 404, body: '{"status":404,"title":"Resource Missing"}' };
    if (url.includes('/accounts/')) return { status: 200, body: JSON.stringify({ id: mockKey.publicKey(), account_id: mockKey.publicKey(), sequence: '1', balances: [line], signers: [], thresholds: {}, flags: {}, data: {}, data_attr: {}, subentry_count: 0 }) };
    const asked = JSON.parse(body ?? '{}') as { id?: number; method?: string };
    if (asked.method === 'getTransaction' && node) return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: { status: node, latestLedgerCloseTime: String(seconds() + 600) } }) };
    return { status: 504, body: '{}' };
  });
});
afterEach(() => {
  stop();
  jest.restoreAllMocks();
});
const nothing = () => {};

it('is not called refused, and a second press makes no second link', async () => {
  const first = await links.makeLink(order('one'), nothing);
  expect(first).toMatchObject({ is: 'unknown', hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect((await links.makeLink(order('one'), nothing)).is).not.toBe('sent');
  expect((await links.makeLink(order('two'), nothing)).is).toBe('refused');
  expect(posted).toHaveLength(1);
});

it('one that went through is there with its key, also after the app was closed', async () => {
  const lost = await links.makeLink(order('one'), nothing);
  expect(await links.waitingLink()).toEqual({ is: 'not-yet' });
  resetClaimLinkIdempotencyForTests();
  node = 'SUCCESS';
  const found = await links.waitingLink();
  if (found.is !== 'made') throw new Error(found.is);
  const [make] = posted;
  expect(found.made).toMatchObject({ amount: '7', txHash: lost.is === 'unknown' ? lost.hash : '', balanceId: make.getClaimableBalanceId(0) });
  const secret = decodeURIComponent(found.made.claimUrl.split('#s=')[1]);
  expect((make.operations[0] as unknown as { claimants: { destination: string }[] }).claimants[0].destination).toBe(Keypair.fromSecret(secret).publicKey());
  // Its key goes from the phone once it was shared.
  await links.linkWasShown(found.made);
  expect([...mockSafe.keys()]).toEqual([]);
  expect(await links.waitingLink()).toEqual({ is: 'nothing' });
});

it('one that never went in lets another be made', async () => {
  await links.makeLink(order('one'), nothing);
  node = 'NOT_FOUND';
  expect(await links.waitingLink()).toEqual({ is: 'did-not' });
  answer = 200;
  expect(await links.makeLink(order('one'), nothing)).toMatchObject({ is: 'sent', value: { amount: '7' } });
});

it('a no of the network is a no, and nothing is kept', async () => {
  answer = 400;
  expect(await links.makeLink(order('one'), nothing)).toMatchObject({ is: 'refused' });
  expect([...mockSafe.keys()]).toEqual([]);
});

it('is not made when the phone cannot keep its key', async () => {
  mockSafeWrites = false;
  expect(await links.makeLink(order('one'), nothing)).toMatchObject({ is: 'refused' });
  expect(posted).toHaveLength(0);
});

describe('one that was never shared', () => {
  const later = (days: number) => jest.spyOn(Date, 'now').mockReturnValue(Date.now() + days * 86_400_000);
  beforeEach(async () => {
    [answer, inIt, known] = [200, 200, true];
    expect((await links.makeLink(order('one'), nothing)).is).toBe('sent');
  });

  it('is there to be shared as long as its time runs', async () => {
    expect(await links.waitingLink()).toMatchObject({ is: 'made' });
    expect(await links.makeLink(order('two'), nothing)).toMatchObject({ is: 'refused', message: expect.stringContaining('was not shared yet') });
    // Horizon does not answer, or does not know it yet: it is kept.
    inIt = 504;
    expect(await links.waitingLink()).toMatchObject({ is: 'made' });
    [inIt, known] = [404, false];
    expect(await links.waitingLink()).toMatchObject({ is: 'made' });
  });

  it('is said to be over afterwards, and another can be made', async () => {
    later(8);
    expect(await links.waitingLink()).toMatchObject({ is: 'over', made: { amount: '7', assetCode: 'XLM' } });
    inIt = 504;
    expect(await links.waitingLink()).toMatchObject({ is: 'over' });
    resetClaimLinkIdempotencyForTests();
    expect(await links.makeLink(order('two'), nothing)).toMatchObject({ is: 'sent' });
  });

  it('is forgotten once the money is out of it', async () => {
    inIt = 404;
    expect(await links.waitingLink()).toEqual({ is: 'nothing' });
    expect([...mockSafe.keys()]).toEqual([]);
    expect(await links.makeLink(order('two'), nothing)).toMatchObject({ is: 'sent' });
  });
});
