/** Send: where a payment leaves from, whom it goes to, and what is said when it is lost. */
import { Keypair, MuxedAccount, Account, StrKey } from '@stellar/stellar-sdk';

const mockKey = Keypair.random();
const mockWallet = StrKey.encodeContract(Buffer.alloc(32, 7));
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockKey.publicKey() }));
jest.mock('../../lib/walletStore', () => ({
  getWalletAddress: async () => mockWallet,
  getSignerSecret: async () => mockKey.secret(),
  getPasskeyId: async () => 'AAAA',
}));
const mockPrompt = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt(), assertWithPrf: jest.fn() }));
const mockContractPays = jest.fn();
jest.mock('../../lib/contractSpend', () => ({ sendAssetFromContract: (...args: unknown[]) => mockContractPays(...args) }));
jest.mock('../../lib/deployWallet', () => ({ deployWalletIfNeeded: jest.fn(async () => undefined) }));
const mockLookup = jest.fn();
jest.mock('../../lib/nameLookup', () => ({ lookupName: (...args: unknown[]) => mockLookup(...args) }));

import { hydrateNetwork } from '../../lib/network';
import { deviceStore } from '../../shared/lib/deviceStore';
import { inDoubt } from '../../shared/lib/depositsPaid';
import { figure, memoTrouble, mostOf, readTo, rounded, send, sourceOf, spendable, type Held, type SendQuote } from '../send';

const other = Keypair.random().publicKey();
const numbered = new MuxedAccount(new Account(other, '0'), '42').accountId();
const xlm = (spending: number, wallet: number): Held => ({ code: 'XLM', issuer: null, name: '', usd: null, account: BigInt(spending) * 10_000_000n, spending: BigInt(spending) * 10_000_000n, wallet: BigInt(wallet) * 10_000_000n });
const units = (n: number) => BigInt(n) * 10_000_000n;
const open = { walletShut: null };

beforeAll(() => hydrateNetwork());
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockContractPays.mockReset();
  mockLookup.mockReset();
  for (const key of deviceStore.keys()) deviceStore.remove(key);
});
afterEach(() => jest.restoreAllMocks());

describe('where it leaves from', () => {
  it('the wallet when that has enough, else the spending account', () => {
    expect(sourceOf(open, xlm(10, 50), units(20), false)).toEqual({ from: 'wallet' });
    expect(sourceOf(open, xlm(30, 5), units(20), false)).toEqual({ from: 'spending' });
  });
  it('only the spending account when the payment has a number or a memo, and then it says what to move', () => {
    expect(sourceOf(open, xlm(10, 50), units(20), true)).toEqual({ move: units(10) });
    expect(sourceOf(open, xlm(10, 50), units(5), true)).toEqual({ from: 'spending' });
  });
  it('split over both, it is moved together first', () => {
    expect(sourceOf(open, xlm(10, 15), units(20), false)).toEqual({ move: units(10) });
  });
  it('never counts money that the app cannot move', () => {
    const shut = { walletShut: 'The website set it up.' };
    expect(sourceOf(shut, xlm(10, 50), units(20), false)).toEqual({ most: units(10) });
    expect(mostOf(shut, xlm(10, 50), false)).toBe(units(10));
    expect(mostOf(open, xlm(10, 50), false)).toBe(units(50));
    expect(mostOf(open, xlm(10, 50), true)).toBe(units(10));
  });
});

it('to a contract or a deposit address the spending account keeps back XLM for the call', () => {
  const on = { network: 'mainnet' as const, callRoom: 750_000n };
  const to = (kind: 'account' | 'contract' | 'numbered', address: string) => ({ address, kind, name: null, request: null, behind: null });
  const contract = StrKey.encodeContract(Buffer.alloc(32, 8));
  expect(spendable(on, xlm(1, 0), to('account', other))).toBe(10_000_000n);
  expect(spendable(on, xlm(1, 0), to('numbered', numbered))).toBe(10_000_000n);
  expect(spendable(on, xlm(1, 0), to('contract', contract))).toBe(9_250_000n);
  // What such a payment can take is more, with a number in it (shared/lib/depositNetworks.ts).
  expect(spendable(on, xlm(1, 0), to('numbered', 'WAAA'))).toBe(8_000_000n);
  expect(spendable(on, { ...xlm(1, 0), code: 'USDC', issuer: other }, to('contract', contract))).toBe(10_000_000n);
});

describe('to whom', () => {
  it('knows accounts, contracts and addresses with a number', async () => {
    expect(await readTo(` ${other} `)).toMatchObject({ is: 'ready', to: { address: other, kind: 'account' } });
    expect(await readTo(mockWallet)).toMatchObject({ is: 'ready', to: { kind: 'contract' } });
    expect(await readTo(numbered)).toMatchObject({ is: 'ready', to: { address: numbered, kind: 'numbered', behind: other } });
  });
  it('reads a pay link with all that it asks for', async () => {
    const link = `https://app.useveilapp.xyz/pay/${numbered}?n=testnet&asset=XLM&amount=5&for=Rent`;
    expect(await readTo(link)).toMatchObject({ is: 'ready', to: { address: numbered, request: { note: 'Rent' } }, asked: { amount: '5', asset: { code: 'XLM', issuer: null }, memo: null } });
    expect(await readTo(link.replace('testnet', 'mainnet'))).toMatchObject({ is: 'no' });
  });
  it('reads a payment request whole, or refuses it whole', async () => {
    expect(await readTo(`web+stellar:pay?destination=${other}&amount=2.5&memo=77&memo_type=MEMO_ID`)).toMatchObject({ is: 'ready', asked: { amount: '2.5', memo: { text: '77', type: 'id' } } });
    expect(await readTo(`web+stellar:pay?destination=${other}&asset_code=USDC`)).toMatchObject({ is: 'no', why: expect.stringContaining('who issued it') });
    expect(await readTo(`web+stellar:pay?destination=${numbered}&memo=77`)).toMatchObject({ is: 'no', why: expect.stringContaining('takes no memo') });
    expect(await readTo(`web+stellar:pay?destination=${other}&network_passphrase=Public+Global+Stellar+Network+%3B+September+2015`)).toMatchObject({ is: 'no', why: 'This request is for mainnet, and your wallet is on the test network now.' });
  });
  it('looks a name up, and says when there is none or no answer', async () => {
    mockLookup.mockResolvedValueOnce({ status: 'resolved', accountId: other });
    expect(await readTo('ada*useveilapp.xyz')).toMatchObject({ is: 'ready', to: { address: other, name: 'ada*useveilapp.xyz' } });
    mockLookup.mockResolvedValueOnce({ status: 'not-found' });
    expect(await readTo('eve*useveilapp.xyz')).toEqual({ is: 'no', why: 'No wallet is registered for eve*useveilapp.xyz.' });
    mockLookup.mockResolvedValueOnce({ status: 'unreachable' });
    expect(await readTo('eve*useveilapp.xyz')).toMatchObject({ is: 'no', why: expect.stringContaining('did not answer') });
  });
  it('says nothing while one types, and says when a whole address is wrong or is a secret key', async () => {
    expect(await readTo('GAAA')).toEqual({ is: 'unfinished' });
    expect(await readTo(`${other.slice(0, 55)}A${other[55] === 'A' ? 'B' : ''}`.slice(0, 56).replace(/.$/, other[55] === 'A' ? 'B' : 'A'))).toMatchObject({ is: 'no' });
    expect(await readTo(Keypair.random().secret())).toMatchObject({ is: 'no', why: expect.stringContaining('secret key') });
  });
  it('lets a memo go only to an account', () => {
    const to = (kind: 'account' | 'contract' | 'numbered', address = other) => ({ address, kind, name: null, request: null, behind: null });
    const memo = { text: '104', type: 'text' };
    expect(memoTrouble(memo, to('account'))).toBeNull();
    expect(memoTrouble(memo, to('contract', mockWallet))).toContain('C…');
    expect(memoTrouble(memo, to('numbered', numbered))).toContain('M');
    expect(memoTrouble({ text: 'x'.repeat(29), type: 'text' }, to('account'))).toContain('28');
  });
});

describe('out of the wallet', () => {
  const quote = (): SendQuote => ({
    network: 'testnet', account: mockKey.publicKey(), wallet: mockWallet, to: { address: other, kind: 'account', name: null, request: null, behind: null },
    asset: { code: 'XLM', issuer: null }, amount: units(20), memo: null, from: 'wallet', fee: '', keeps: 0n, opens: false, note: null, numbered: null, passkey: true,
  });
  const HASH = 'ab'.repeat(32);
  const deploy = jest.fn();
  const pays = (end: () => unknown) => mockContractPays.mockImplementation(async (...args: unknown[]) => {
    (args[4] as (sent: object) => void)({ hash: HASH, until: 1_900_000_000 });
    return end();
  });

  it('says each step, and that it was sent', async () => {
    pays(() => HASH);
    const steps: string[] = [];
    expect(await send(quote(), deploy as never, (doing) => void steps.push(doing.is))).toMatchObject({ is: 'sent', hash: HASH });
    expect(steps).toEqual(['checking', 'passkey', 'sending', 'sent']);
    expect(mockContractPays).toHaveBeenCalledWith(mockWallet, other, '20', undefined, expect.any(Function));
    expect(inDoubt(other, 'testnet')).toBeNull();
  });
  it('a lost answer is not a no: it is kept, with its hash, until it is known', async () => {
    pays(() => { throw new Error('Transaction timed out — check status manually.'); });
    expect(await send(quote(), deploy as never, () => {})).toMatchObject({ is: 'unknown', hash: HASH, until: 1_900_000_000 });
    expect(inDoubt(other, 'testnet')).toMatchObject({ hash: HASH });
  });
  it('a no of the network is a no, and nothing is kept', async () => {
    pays(() => { throw new Error('Transaction failed: FAILED'); });
    expect(await send(quote(), deploy as never, () => {})).toMatchObject({ is: 'refused' });
    expect(inDoubt(other, 'testnet')).toBeNull();
  });
});

it('writes amounts with every digit, and balances never higher than they are', () => {
  expect(figure(12_345_678_900_000n)).toBe('1,234,567.89');
  expect(rounded(99_841_239_999n)).toBe('9,984.1239');
  expect(rounded(1_234n)).toBe('0.0001234');
});
