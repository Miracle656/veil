/** Deposit addresses with real money: on the spending account only, made only when they can be paid, and paid a little at a time. */
import { Account, Keypair, MuxedAccount } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
jest.mock('../../lib/passkey', () => ({ requirePasskey: async () => {} }));
let mockSource = 'prf';
jest.mock('../../lib/feePayerSource', () => ({ ...jest.requireActual('../../lib/feePayerSource'), getFeePayerInfo: async () => ({ address: 'G', source: mockSource }) }));

import { NETWORKS, hydrateNetwork, setNetwork } from '../../lib/network';
import { deviceStore } from '../../shared/lib/deviceStore';
import { issuerOf } from '../../shared/lib/depositToPay';
import { decodeSpendingAddress } from '../../shared/lib/spendingAddress';
import * as deposits from '../deposits';
import { closed } from '../open';
import { catchAll, type Asked } from '../testing/http';

const me = Keypair.random();
const payer = Keypair.random().publicKey();
const usdc = () => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuerOf('USDC', 'mainnet'), balance: '1.0000000', limit: '1000.0000000', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' });

let asked: Asked[];
let open: boolean;
let holdsUsdc: boolean;
let payments: Record<string, unknown>[];
let release = () => {};
const say = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body) });
const answer = async (question: Asked) => {
  asked.push(question);
  const { url, body } = question;
  if (body?.includes('getLatestLedger')) return say({ jsonrpc: '2.0', id: 1, result: { sequence: 60_000_000 } });
  if (url.includes('/payments')) return say({ _embedded: { records: url.includes('cursor=') && !/cursor=257/.test(url) ? [] : payments } });
  if (/\/accounts\/G/.test(url)) {
    if (!open) return say({ status: 404 }, 404);
    const id = /\/accounts\/(G[A-Z0-9]{55})/.exec(url)![1];
    return say({ id, account_id: id, sequence: '1', subentry_count: 0, balances: [...(holdsUsdc ? [usdc()] : []), { asset_type: 'native', balance: '50.0000000', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' }] });
  }
  return say({ _embedded: { records: [] }, core_latest_ledger: 60_000_000, history_latest_ledger: 60_000_000 });
};

beforeEach(async () => {
  asked = [];
  open = true;
  holdsUsdc = true;
  payments = [];
  mockSource = 'prf';
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  mockSecure.clear();
  mockSecure.set('veil_signer_secret_mainnet', me.secret());
  await hydrateNetwork();
  await setNetwork('mainnet');
  release = catchAll(answer);
});
afterEach(() => release());

const make = async (wanted: Parameters<typeof deposits.makeAddress>[0]) => {
  const made = await deposits.makeAddress(wanted);
  if (!made.ok) throw new Error(made.why);
  return made;
};
const paid = (number: string | null, amount: string) => ({
  id: '257698037760000001', paging_token: '257698037760000001', type: 'payment', transaction_successful: true, transaction_hash: 'ab'.repeat(32), created_at: new Date().toISOString(),
  from: payer, to: me.publicKey(), ...(number && { to_muxed: 'M', to_muxed_id: number }), amount, asset_type: 'native',
});

it('makes one on the spending account, and its link says that it is for real money', async () => {
  const { made, link } = await make({ name: 'Ada', asset: 'USDC', amount: '5' });
  expect(made.kind).toBe('account');
  expect(decodeSpendingAddress(made.address)).toMatchObject({ account: me.publicKey(), id: made.id });
  expect(Object.fromEntries(new URL(link).searchParams)).toMatchObject({ n: 'mainnet', asset: 'USDC', amount: '5' });
  expect(link).not.toContain('Ada');
  expect([...new Set(asked.map(({ url }) => new URL(url).host))]).not.toContain('horizon-testnet.stellar.org');
});

it('makes none that Stellar would refuse to pay: for an account that is not open, or in a coin it cannot hold', async () => {
  holdsUsdc = false;
  expect(await deposits.readPayableIn()).toMatchObject({ open: true, can: ['XLM'], not: ['USDC', 'EURC'] });
  expect(await deposits.makeAddress({ name: 'Ada', asset: 'USDC' })).toMatchObject({ ok: false, why: expect.stringContaining('cannot hold USDC yet') });
  open = false;
  expect(await deposits.readPayableIn()).toMatchObject({ open: false, can: [] });
  expect(await deposits.makeAddress({ name: 'Ada' })).toMatchObject({ ok: false, why: expect.stringContaining('about 2 XLM') });
  expect((await deposits.keptDeposits())!.addresses).toEqual([]);
});

it('shows what came in under its name, apart what has another number, and counts nothing that came without one', async () => {
  const { made } = await make({ name: 'Ada', asset: 'XLM', amount: '5' });
  payments = [paid(null, '7.0000000'), { ...paid('99', '3.0000000'), id: '257698037760000002', paging_token: '257698037760000002' }, { ...paid(made.id, '5.0000000'), id: '257698037760000003', paging_token: '257698037760000003' }];
  const now = (await deposits.readDepositsNow())!;
  expect(now.addresses[0].cameIn).toMatchObject({ state: 'paid', totals: { XLM: 50_000_000n } });
  expect(now.addresses[0].cameIn.deposits).toHaveLength(1);
  expect(now.unknown.map(({ id }) => id)).toEqual(['99']);
});

describe('paying one', () => {
  const XLM = { code: 'XLM', issuer: null };
  const other = new MuxedAccount(new Account(payer, '0'), '42').accountId();
  const read = async (text: string) => {
    const is = await deposits.readPayable(text);
    if (!is?.ok) throw new Error(is?.why ?? 'not read');
    return is.request;
  };

  it('from a pay link, at most ten at a time', async () => {
    const request = await read(`https://app.useveilapp.xyz/pay/${other}?n=mainnet&asset=XLM&amount=25`);
    expect(deposits.mostAtOnce(request)).toBe(100_000_000n);
    expect(await deposits.quotePay({ request, asset: XLM, typed: '25' })).toEqual({ ok: false, why: 'While this is new on mainnet, Veil pays a deposit address at most 10 XLM at a time.' });
    expect(await deposits.quotePay({ request, asset: XLM, typed: '10' })).toMatchObject({ ok: true, quote: { network: 'mainnet', amount: 100_000_000n } });
    expect(await deposits.quotePay({ request, asset: { code: 'AQUA', issuer: payer }, typed: '1' })).toMatchObject({ ok: false, why: expect.stringContaining('XLM, USDC or EURC only') });
  });

  it('that came without a link, as any account: an exchange gives such an address too', async () => {
    const request = await read(other);
    expect(deposits.mostAtOnce(request)).toBeNull();
    expect(await deposits.quotePay({ request, asset: XLM, typed: '25' })).toMatchObject({ ok: true });
  });

  it('that starts with W, or is for the test network, not at all', async () => {
    const { encodeMuxedContract } = jest.requireActual('@veil/muxed-contract') as typeof import('@veil/muxed-contract');
    const { StrKey } = jest.requireActual('@stellar/stellar-sdk') as typeof import('@stellar/stellar-sdk');
    const w = encodeMuxedContract(StrKey.encodeContract(Buffer.alloc(32, 7)), 42n);
    expect(await deposits.readPayable(w)).toMatchObject({ ok: false, why: expect.stringContaining('works on the test network only') });
    expect(await deposits.readPayable(`https://app.useveilapp.xyz/pay/${other}?n=testnet`)).toMatchObject({ ok: false, why: expect.stringContaining('This link is for the test network') });
  });
});

describe('a key that may be lost', () => {
  it('is said with real money every time, and never of one that the passkey finds again', async () => {
    expect(await deposits.keyMayBeLost()).toBeNull();
    mockSource = 'random';
    expect(await deposits.keyMayBeLost()).toContain('on this phone alone');
    mockSource = 'unknown';
    expect(await deposits.keyMayBeLost()).toContain('does not know');
    await setNetwork('testnet');
    expect(await deposits.keyMayBeLost()).toBeNull();
  });
});

it('beside deposit addresses, Yield, perps and agent limits take no real money', () => {
  expect(NETWORKS.mainnet.name).toBe('mainnet');
  expect(closed('deposits', 'mainnet')).toBeNull();
  for (const feature of ['yield-put-in', 'perps', 'agent'] as const) expect(closed(feature, 'mainnet')).not.toBeNull();
});
