/**
 * Money links on a small ledger of their own: what is signed for each, that no key is
 * kept, and that an answer that got lost makes no second link and takes nothing twice.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Asset, Keypair, Networks, StrKey, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

const mockSender = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const mockTaker = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9));
let mockMe = mockSender;
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockMe.publicKey() }));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => null, getSignerSecret: async () => mockMe.secret(), readSignerSecret: async () => mockMe.secret(), getPasskeyId: async () => 'AAAA' }));
const mockPasskey = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPasskey(), assertWithPrf: jest.fn() }));
jest.mock('../../lib/networkTime', () => ({ networkNow: async () => Math.floor(Date.now() / 1000) }));
/** An older link that this phone made and nobody has seen, as the secure store has it. */
let mockUnshared: string | null = null;
const mockForget = jest.fn(async (_key: string) => {});
jest.mock('expo-secure-store', () => ({ getItemAsync: async (key: string) => (key.includes('money_link_sent') ? mockUnshared : null), setItemAsync: async () => {}, deleteItemAsync: (key: string) => mockForget(key) }));

import { hydrateNetwork, setNetwork } from '../../lib/network';
import { NOTIFIED_MOVEMENTS_KEY, __resetNotifiedMovementsForTest } from '../../lib/notifiedMovements';
import { USDC_TESTNET_ISSUER } from '../../shared/lib/assets';
import { deviceStore } from '../../shared/lib/deviceStore';
import { inLink, resolveDeepLink } from '../../lib/deepLinks';
import * as moneyLinks from '../../shared/lib/moneyLink';
import { OTHER_NETWORK } from '../act';
import { BUSY } from '../linkLedger';
import * as links from '../moneyLink';
import * as taking from '../takeLink';
import { catchAll } from '../testing/http';

const [S, T] = [mockSender.publicKey(), mockTaker.publicKey()];
const ticket = (account = S) => ({ network: 'testnet' as const, account });
const native = (balance: string) => ({ asset_type: 'native', balance, buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' });
const usdc = (balance: string) => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_TESTNET_ISSUER, balance, limit: '922337203685.4775807', buying_liabilities: '0.0000000', is_authorized: true });
type Account = moneyLinks.LinkAccount;

let accounts: Map<string, Account>;
let operations: Map<string, Record<string, unknown>[]>;
let balances: links.OldRecord[];
let posted: Transaction[];
/** What Horizon answers to each one that is sent: 200 lands it, `lost` lands it with no answer, `gone` does not land it and gives none. */
let answers: (200 | 'lost' | 'gone' | 'fee' | 'refused')[];
/** The network's own time, in Unix seconds. */
let clock: number;
let stop: () => void;

const open = (id: string, lines: moneyLinks.LinkAccount['balances'], more: Partial<Account> = {}) =>
  accounts.set(id, { account_id: id, sequence: '27707000000000000', subentry_count: lines.length - 1, balances: lines, signers: [{ key: id, weight: 1 }], ...more });
/** Does what the transactions of this test do, and nothing else. */
function land(tx: Transaction) {
  const into = (id: string, coin: Asset, amount: string, way = 1n) => {
    const account = accounts.get(id)!;
    const line = account.balances.find((one) => (coin.isNative() ? one.asset_type === 'native' : one.asset_code === coin.getCode()))!;
    line.balance = `${(moneyLinks.amountUnits(line.balance) + way * moneyLinks.amountUnits(amount)).toString().padStart(8, '0').replace(/(\d{7})$/, '.$1')}`;
  };
  const note = (id: string, record: Record<string, unknown>) => operations.set(id, [...(operations.get(id) ?? []), { ...record, transaction_hash: tx.hash().toString('hex') }]);
  accounts.get(tx.source)!.sequence = tx.sequence;
  for (const op of tx.operations) {
    const from = op.source ?? tx.source;
    if (op.type === 'createAccount') {
      open(op.destination, [native('0.0000000')], { sequence: '1' });
      into(op.destination, Asset.native(), op.startingBalance);
      into(from, Asset.native(), op.startingBalance, -1n);
    } else if (op.type === 'changeTrust') {
      const account = accounts.get(from)!;
      account.balances = account.balances.filter((one) => one.asset_code !== 'USDC');
      if (op.limit !== '0.0000000') account.balances.unshift(usdc('0.0000000'));
      account.subentry_count += op.limit === '0.0000000' ? -1 : 1;
    } else if (op.type === 'payment') {
      into(op.destination, op.asset, op.amount);
      into(from, op.asset, op.amount, -1n);
    } else if (op.type === 'setOptions') {
      const account = accounts.get(from)!;
      const signer = op.signer as unknown as { ed25519PublicKey: string; weight: number };
      account.signers = [...account.signers.filter(({ key }) => key !== signer.ed25519PublicKey), ...(signer.weight ? [{ key: signer.ed25519PublicKey, weight: 1 }] : [])];
      account.subentry_count += signer.weight ? 1 : -1;
      if (op.homeDomain) account.home_domain = op.homeDomain;
      note(from, { type: 'set_options', signer_key: signer.weight ? signer.ed25519PublicKey : undefined });
    } else if (op.type === 'claimClaimableBalance') {
      const at = balances.findIndex(({ id }) => id === op.balanceId);
      const [{ asset, amount }] = balances.splice(at, 1);
      into(from, asset === 'native' ? Asset.native() : new Asset('USDC', USDC_TESTNET_ISSUER), amount);
      note(op.balanceId, { type: 'claim_claimable_balance', source_account: from });
    } else if (op.type === 'accountMerge') {
      into(op.destination, Asset.native(), accounts.get(from)!.balances.find((one) => one.asset_type === 'native')!.balance);
      accounts.delete(from);
      note(from, { type: 'account_merge', into: op.destination });
    } else if (!/SponsoringFutureReserves/.test(op.type)) throw new Error(`Not on this ledger: ${op.type}`);
  }
}

const page = (records: unknown[]) => ({ status: 200, body: JSON.stringify({ _embedded: { records } }) });
const missing = { status: 404, body: '{"status":404,"title":"Resource Missing"}' };
const code = (transaction: string) => ({ status: 400, body: JSON.stringify({ extras: { result_codes: { transaction } } }) });

beforeEach(() => {
  mockMe = mockSender;
  mockPasskey.mockClear();
  mockUnshared = null;
  mockForget.mockClear();
  accounts = new Map();
  operations = new Map();
  balances = [];
  posted = [];
  answers = [];
  clock = 1;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  void hydrateNetwork();
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  open(S, [usdc('50.0000000'), native('40.0000000')]);
  stop = catchAll(async ({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    if (method === 'POST' && pathname === '/transactions') {
      const tx = TransactionBuilder.fromXDR(new URLSearchParams(body ?? '').get('tx')!, Networks.TESTNET) as Transaction;
      posted.push(tx);
      const answer = answers.shift() ?? 200;
      if (answer === 'fee') return code('tx_insufficient_fee');
      if (answer === 'refused') return code('tx_bad_auth');
      if (answer !== 'gone') {
        if (!accounts.has(tx.source)) return code('tx_no_source_account');
        land(tx);
      }
      return answer === 200 ? { status: 200, body: JSON.stringify({ hash: tx.hash().toString('hex') }) } : { status: 504, body: '{}' };
    }
    if (method === 'POST') {
      const { params } = JSON.parse(body!) as { params: { hash: string } };
      const landed = [...operations.values()].flat().some(({ transaction_hash }) => transaction_hash === params.hash);
      return { status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { status: landed ? 'SUCCESS' : 'NOT_FOUND', latestLedger: 2, oldestLedger: 1, latestLedgerCloseTime: String(clock), oldestLedgerCloseTime: '1' } }) };
    }
    if (pathname === '/ledgers') return page([{ base_reserve_in_stroops: 5_000_000 }]);
    if (pathname === '/fee_stats') return { status: 200, body: JSON.stringify({ fee_charged: { p99: '40000' } }) };
    if (pathname === '/accounts') return page([...accounts.values()].filter(({ signers }) => signers.some(({ key }) => key === searchParams.get('signer'))));
    if (pathname === '/claimable_balances') return page(balances);
    const [, what, id, rest] = pathname.split('/');
    if (what === 'claimable_balances' && !rest) {
      const one = balances.find((balance) => balance.id === id);
      return one ? { status: 200, body: JSON.stringify(one) } : missing;
    }
    if (rest === 'operations') {
      const all = operations.get(id) ?? [];
      return page(searchParams.get('order') === 'desc' ? [...all].reverse().slice(0, 1) : all);
    }
    if (what === 'accounts') return accounts.has(id) ? { status: 200, body: JSON.stringify(accounts.get(id)) } : missing;
    return missing;
  });
});
afterEach(() => {
  stop();
  jest.restoreAllMocks();
});

const quiet = () => {};
const order = (more: Partial<links.LinkOrder> = {}): links.LinkOrder => ({ ...ticket(), coin: 'USDC', amount: 50_000_000n, note: 'For the taxi', forNew: true, ...more });
const make = async (more: Partial<links.LinkOrder> = {}) => {
  const ended = await links.makeLink(order(more), quiet);
  if (ended.is !== 'sent') throw new Error(JSON.stringify(ended));
  return ended.value;
};
/** As the app has it when the link is opened. */
const refOf = (url: string): taking.LinkRef => ({ network: 'testnet', secret: inLink(new URLSearchParams(resolveDeepLink(url).split('?')[1]).get('k')!)!.secret });
const inStore = () => deviceStore.keys().map((key) => `${key} ${deviceStore.get(key)}`).join('\n');
const signedBy = (tx: Transaction, key: Keypair) => tx.signatures.some((one) => key.verify(tx.hash(), one.signature()));

describe('making one', () => {
  it('puts the money and 3.5 XLM into an account of its own, and keeps no key', async () => {
    const made = await make();
    expect(posted[0].operations.map(({ type }) => type)).toEqual(['createAccount', 'changeTrust', 'payment', 'setOptions']);
    expect(accounts.get(made.address)!.balances.map(({ balance }) => balance)).toEqual(['5.0000000', '3.5000000']);
    expect(made.url).toMatch(/^https:\/\/app\.useveilapp\.xyz\/mt#[1-9A-HJ-NP-Za-km-z]{25}\.For_the_taxi$/);
    expect(made.note).toBe('For the taxi');
    expect(inStore()).toContain(made.address);
    expect(inStore()).not.toMatch(/S[A-Z2-7]{55}/);
    expect(inStore()).not.toContain(/#(\w{25})/.exec(made.url)![1]);
    expect(mockPasskey).toHaveBeenCalledTimes(1);
  });
  it('is held to its limits before the passkey is asked', async () => {
    for (const [more, said] of [
      [{ amount: 1_000_000_001n }, 'At most 100 USDC'],
      [{ amount: 1n }, 'At least 0.01 USDC'],
      [{ coin: 'XLM', amount: 9_999_999n }, 'At least 1 XLM'],
      [{ coin: 'XLM', amount: 10_000_000_001n }, 'At most 1,000 XLM'],
      [{ coin: 'XLM', amount: 390_000_000n }, 'It needs 1.50002 XLM more'],
      [{ note: 'see veil.com' }, 'A note cannot have a link'],
    ] as [Partial<links.LinkOrder>, string][]) {
      expect(await links.makeLink(order(more), quiet)).toMatchObject({ is: 'refused', message: expect.stringContaining(said) });
    }
    expect(mockPasskey).not.toHaveBeenCalled();
    expect(posted).toHaveLength(0);
  });
  it('whose answer got lost stands in the list, and no second one is made until it is known', async () => {
    answers = ['gone'];
    expect(await links.makeLink(order(), quiet)).toMatchObject({ is: 'unknown' });
    expect(await links.makeLink(order(), quiet)).toEqual({ is: 'refused', message: links.ONE_WAITING });
    expect((await links.readLinks())!.links).toMatchObject([{ is: 'sent', amount: 50_000_000n }]);
    expect(posted).toHaveLength(1);
    clock = Math.floor(Date.now() / 1000) + 600;
    expect((await links.readLinks())!.links).toMatchObject([{ is: 'did-not' }]);
    // The account has not moved on, so it is the same link again.
    expect((await make()).address).toBe((posted[0].operations[0] as { destination?: string }).destination);
  });
  it('that landed without an answer is open, and can be shown', async () => {
    answers = ['lost'];
    await links.makeLink(order(), quiet);
    const { links: [row] } = (await links.readLinks())!;
    expect(row).toMatchObject({ is: 'open', note: 'For the taxi' });
    const shown = await links.showLink(ticket(), row, quiet);
    const { value } = shown as { value: links.MadeLink };
    expect(value).toMatchObject({ address: row.address, note: 'For the taxi' });
    expect(Keypair.fromSecret(refOf(value.url).secret).publicKey()).toBe(row.address);
  });
  it('with real money costs no more than was said: when Stellar asks for more, nothing is sent', async () => {
    await setNetwork('mainnet');
    answers = ['fee', 200];
    expect(await links.makeLink({ ...order(), network: 'mainnet' }, quiet)).toEqual({ is: 'refused', message: BUSY });
    expect(posted).toHaveLength(1);
    expect(BigInt(posted[0].fee)).toBe(links.costOf('USDC', true, 'mainnet').fee);
    await setNetwork('testnet');
  });
  it('says whether money waits in one that only this account takes back', async () => {
    expect(await links.linksWait('testnet', S)).toBe(false);
    const made = await make();
    expect(await links.linksWait('testnet', S)).toBe(true);
    accounts.delete(made.address);
    expect(await links.linksWait('testnet', S)).toBe(false);
  });
  it('is not made while the app shows the other kind of money', async () => {
    await setNetwork('mainnet');
    expect(await links.makeLink(order(), quiet)).toMatchObject({ is: 'refused', message: OTHER_NETWORK });
    expect(posted).toHaveLength(0);
    await setNetwork('testnet');
  });
});

describe('the list', () => {
  it('has the open links on a phone that knows nothing of them, and leaves other accounts alone', async () => {
    const made = await make();
    for (const key of deviceStore.keys()) deviceStore.remove(key);
    const shared = Keypair.random().publicKey();
    open(shared, [native('900.0000000')], { signers: [{ key: shared, weight: 1 }, { key: S, weight: 1 }], home_domain: moneyLinks.markOf('12345') });
    const now = (await links.readLinks())!;
    expect(now.links).toEqual([{ address: made.address, number: '27707000000000001', coin: 'USDC', amount: 50_000_000n, start: 35_000_000n, note: null, at: null, is: 'open' }]);
    expect(await links.takeBack(ticket(), { address: shared, number: '12345' }, quiet)).toMatchObject({ is: 'refused' });
    expect(posted).toHaveLength(1);
  });
  it('takes one back with the spending key alone, all of it', async () => {
    const made = await make({ coin: 'XLM' });
    const { links: [row] } = (await links.readLinks())!;
    expect(await links.takeBack(ticket(), row, quiet)).toMatchObject({ is: 'sent', value: { coin: 'XLM', amount: 65_000_000n } });
    expect(posted[1].source).toBe(made.address);
    expect(posted[1].signatures).toHaveLength(1);
    expect(signedBy(posted[1], mockSender)).toBe(true);
    expect((await links.readLinks())!.links).toMatchObject([{ is: 'back' }]);
  });
  it('says so when somebody took it just before', async () => {
    const made = await make();
    const { links: [row] } = (await links.readLinks())!;
    mockMe = mockTaker;
    expect(await taking.takeLink(refOf(made.url), ticket(T), quiet)).toMatchObject({ is: 'sent' });
    mockMe = mockSender;
    expect(await links.takeBack(ticket(), row, quiet)).toEqual({ is: 'refused', message: links.TAKEN_FIRST });
    expect((await links.readLinks())!.links).toMatchObject([{ is: 'taken' }]);
  });
});

describe('taking one', () => {
  it('somebody with no account gets the money, the XLM and an account, and is not asked twice for a passkey they just made', async () => {
    const { url, address } = await make();
    mockMe = mockTaker;
    mockPasskey.mockClear();
    expect(await taking.lookAtLink(refOf(url), null)).toEqual({ is: 'ready', coin: 'USDC', amount: 50_000_000n, beside: 35_000_000n, forNew: true, lend: 0n, own: false });
    expect(await taking.takeLink(refOf(url), ticket(T), quiet, { justMade: true })).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 50_000_000n, xlm: 35_000_000n } });
    expect(mockPasskey).not.toHaveBeenCalled();
    expect(posted[1].source).toBe(address);
    expect(accounts.get(T)!.balances.map(({ balance }) => balance)).toEqual(['5.0000000', '3.5000000']);
    expect(await taking.lookAtLink(refOf(url), T)).toMatchObject({ is: 'mine' });
    expect(await taking.lookAtLink(refOf(url), S)).toMatchObject({ is: 'taken' });
    expect(inStore()).not.toMatch(/S[A-Z2-7]{55}/);
  });
  it('a link without the XLM for a new account says that only a wallet can take it', async () => {
    const { url } = await make({ forNew: false });
    // This ledger keeps no reserve for anybody, so the record says whose it is.
    const link = accounts.get(posted[0].operations.find(({ type }) => type === 'createAccount')!['destination' as never] as string)!;
    link.num_sponsored = 4;
    expect(await taking.lookAtLink(refOf(url), null)).toMatchObject({ is: 'ready', forNew: false, beside: 6_000_000n });
    open(T, [native('1.0000000')]);
    mockMe = mockTaker;
    expect(await taking.takeLink(refOf(url), ticket(T), quiet)).toMatchObject({ is: 'sent' });
  });
  it('a lost answer is looked up on the ledger, and it is told once', async () => {
    const { url } = await make();
    mockMe = mockTaker;
    answers = ['lost'];
    expect(await taking.takeLink(refOf(url), ticket(T), quiet)).toMatchObject({ is: 'sent', value: { amount: 50_000_000n } });
  });
  it('no answer and still there: it is not known, and nobody is told that it is theirs', async () => {
    const { url } = await make();
    mockMe = mockTaker;
    answers = ['gone'];
    expect(await taking.takeLink(refOf(url), ticket(T), quiet)).toMatchObject({ is: 'unknown' });
    expect(await taking.lookAtLink(refOf(url), T)).toMatchObject({ is: 'ready' });
  });
  it('the second of two is told that the money went to somebody else', async () => {
    const { url } = await make();
    mockMe = mockTaker;
    await taking.takeLink(refOf(url), ticket(T), quiet);
    mockMe = Keypair.random();
    expect(await taking.takeLink(refOf(url), ticket(mockMe.publicKey()), quiet)).toEqual({ is: 'refused', message: taking.TAKEN_BY_ANOTHER });
  });
  it('bids more when Stellar is busy, and says so when that is not enough', async () => {
    const { url } = await make();
    mockMe = mockTaker;
    answers = ['fee', 'fee'];
    expect(await taking.takeLink(refOf(url), ticket(T), quiet)).toEqual({ is: 'refused', message: 'Stellar is busy. Nothing moved. Try again in a few minutes.' });
    expect(posted.slice(1).map((tx) => Number(tx.fee) / tx.operations.length)).toEqual([100, 80_000]);
    answers = ['refused'];
    expect(await taking.takeLink(refOf(url), ticket(T), quiet)).toMatchObject({ is: 'refused', message: expect.stringContaining('still in the link') });
  });
  it('that is one’s own: it came back, also when the answer got lost, and whoever opens it later is told who has it', async () => {
    const { url } = await make();
    answers = ['lost'];
    expect(await taking.takeLink(refOf(url), ticket(), quiet)).toMatchObject({ is: 'sent', value: { amount: 50_000_000n } });
    expect(await taking.lookAtLink(refOf(url), S)).toMatchObject({ is: 'taken-back', byMe: true });
    expect(await taking.takeLink(refOf(url), ticket(), quiet)).toEqual({ is: 'refused', message: 'You took it back. The money is in your account.' });
    mockMe = mockTaker;
    expect(await taking.lookAtLink(refOf(url), T)).toEqual({ is: 'taken-back', hash: expect.any(String) });
    expect(await taking.takeLink(refOf(url), ticket(T), quiet)).toEqual({ is: 'refused', message: taking.TAKEN_BACK });
  });
  it('a link that is damaged is not asked about', async () => {
    await expect(taking.lookAtLink({ network: 'testnet', secret: 'SABC' }, null)).rejects.toThrow('not right');
  });
});

describe('an older link', () => {
  const link = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13));
  const soon = Math.floor(Date.now() / 1000) + 86_400;
  const balance = (until = soon): links.OldRecord => ({
    id: '00000000da0d57da7d4850e7fc10d2a9d0ebc731f7afb40574c03395b17d49149b91f5be', asset: `USDC:${USDC_TESTNET_ISSUER}`, amount: '1.0000000',
    claimants: [{ destination: S, predicate: { not: { abs_before_epoch: String(until) } } }, { destination: link.publicKey(), predicate: { unconditional: true } }],
  });
  const ref = { network: 'testnet' as const, secret: link.secret(), balanceId: balance().id };

  it('waits in the list, is made ready with 3.5 XLM, and then anybody can take it', async () => {
    balances = [balance()];
    expect(await taking.lookAtLink(ref, null)).toMatchObject({ is: 'ready', amount: 10_000_000n, forNew: false, lend: 22_000_000n });
    const row = (await links.readLinks())!.old[0];
    expect(row).toMatchObject({ is: 'waiting', until: soon, claimant: link.publicKey(), unshared: false });
    expect(await links.getReady(ticket(), row, quiet)).toMatchObject({ is: 'sent' });
    expect(posted[0].operations).toMatchObject([{ type: 'createAccount', destination: link.publicKey(), startingBalance: '3.5000000' }]);
    expect((await links.readLinks())!.old).toMatchObject([{ is: 'ready' }]);
    expect(await taking.lookAtLink(ref, null)).toMatchObject({ is: 'ready', amount: 10_000_000n, beside: 35_000_000n, forNew: true, lend: 0n });
    mockMe = mockTaker;
    expect(await taking.takeLink(ref, ticket(T), quiet, { justMade: true })).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n } });
    expect(accounts.get(T)!.balances.map(({ balance: has }) => has)).toEqual(['1.0000000', '3.5000000']);
  });
  it('is taken by somebody with an account, who gives it 2.2 XLM for a moment', async () => {
    balances = [balance()];
    open(T, [native('9.0000000')]);
    mockMe = mockTaker;
    // What was their own is not counted as what came.
    expect(await taking.takeLink(ref, ticket(T), quiet)).toMatchObject({ is: 'sent', value: { amount: 10_000_000n, xlm: 0n } });
    expect(posted[0].operations).toMatchObject([{ type: 'createAccount', startingBalance: '2.2000000' }]);
    expect(accounts.get(T)!.balances.map(({ balance: has }) => has)).toEqual(['1.0000000', '9.0000000']);
    expect(mockPasskey).toHaveBeenCalledTimes(1);
  });
  it('comes back when its time is over, and is not taken any more', async () => {
    balances = [balance(soon - 172_800)];
    expect(await taking.lookAtLink(ref, null)).toEqual({ is: 'time-over' });
    const row = (await links.readLinks())!.old[0];
    expect(row.is).toBe('over');
    expect(row.xlm).toBe(0n);
    expect(await taking.takeOldBack(ticket(), row, quiet)).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n } });
    expect(balances).toEqual([]);
    // Whoever opens it now is told so, and its sender that they have it.
    expect(await taking.lookAtLink(ref, S)).toMatchObject({ is: 'taken-back', byMe: true });
    expect(await taking.lookAtLink(ref, T)).toEqual({ is: 'taken-back', hash: expect.any(String) });
  });
  it('comes back to an account with USDC off when the XLM for turning it on is free, and says so before the passkey', async () => {
    balances = [balance(soon - 172_800)];
    const row = (await links.readLinks())!.old[0];
    // Stellar keeps 1 XLM of an account aside, and 0.5 more for USDC.
    open(S, [native('1.3000000')]);
    expect(await taking.takeOldBack(ticket(), row, quiet)).toEqual({ is: 'refused', message: `Your spending account needs 0.50002 XLM to spare for this, and it has 0.3. Nothing was sent. Send at least 0.20002 XLM to ${S} first.` });
    expect(mockPasskey).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    open(S, [native('1.5000200')]);
    expect(await taking.takeOldBack(ticket(), row, quiet)).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n } });
    expect(posted[0].operations).toMatchObject([{ type: 'changeTrust' }, { type: 'claimClaimableBalance' }]);
  });
  it('comes back whole to its sender, who opens the link: before its time is over, and after', async () => {
    for (const until of [soon, soon - 172_800]) {
      balances = [balance(until)];
      open(link.publicKey(), [native('3.5000000')], { sequence: '1' });
      expect(await taking.lookAtLink(ref, S)).toMatchObject({ is: 'ready', own: true, amount: 10_000_000n, beside: 35_000_000n });
      expect(await taking.takeLink(ref, ticket(), quiet)).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n, xlm: 35_000_000n } });
      expect(accounts.has(link.publicKey())).toBe(false);
    }
    // Over for everybody else, and for a key whose own time is over too.
    balances = [balance(soon - 172_800)];
    expect(await taking.lookAtLink(ref, T)).toEqual({ is: 'time-over' });
    expect(await taking.takeLink(ref, { network: 'testnet', account: T }, quiet)).toMatchObject({ is: 'refused' });
    balances[0].claimants[1].predicate = { abs_before_epoch: String(soon - 172_800) };
    expect(await taking.lookAtLink(ref, S)).toEqual({ is: 'time-over' });
  });
  it('that was made ready says what stays in it when only the money is taken back', async () => {
    balances = [balance(soon - 172_800)];
    open(link.publicKey(), [native('3.5000000')], { sequence: '1' });
    const row = (await links.readLinks())!.old[0];
    expect(row).toMatchObject({ is: 'over', xlm: 35_000_000n, unshared: false });
    expect(await taking.takeOldBack(ticket(), row, quiet)).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n, xlm: 0n, left: 35_000_000n } });
    // The link still has it, for whoever opens it.
    expect(await taking.lookAtLink(ref, S)).toMatchObject({ is: 'ready', coin: 'XLM', amount: 35_000_000n });
    expect(await taking.takeLink(ref, ticket(), quiet)).toMatchObject({ is: 'sent', value: { coin: 'XLM', amount: 35_000_000n } });
  });
  it('that was never shared comes back whole from the list, and its key is kept for as long as it moves something', async () => {
    mockUnshared = JSON.stringify({ made: { balanceId: balance().id, claimUrl: `https://app.useveilapp.xyz/claim/${balance().id}?network=testnet&note=Hello#s=${link.secret()}` } });
    open(link.publicKey(), [native('3.5000000')], { sequence: '1' });
    await links.readLinks();
    await new Promise((done) => setTimeout(done, 5));
    expect(mockForget).not.toHaveBeenCalled();
    balances = [balance(soon - 172_800)];
    const row = (await links.readLinks())!.old[0];
    expect(row).toMatchObject({ is: 'over', xlm: 35_000_000n, unshared: true });
    expect(await taking.takeOldBack(ticket(), row, quiet)).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n, xlm: 35_000_000n } });
    expect(accounts.has(link.publicKey())).toBe(false);
    await links.readLinks();
    await new Promise((done) => setTimeout(done, 5));
    expect(mockForget).toHaveBeenCalledTimes(1);
  });
  it('of somebody else’s key is refused', async () => {
    balances = [balance()];
    await expect(taking.lookAtLink({ ...ref, secret: mockTaker.secret() }, null)).rejects.toThrow('not right');
    expect(StrKey.isValidEd25519PublicKey(link.publicKey())).toBe(true);
  });
});

describe('money of one’s own that comes back', () => {
  const link = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13));
  const over: links.OldRecord = {
    id: '00000000da0d57da7d4850e7fc10d2a9d0ebc731f7afb40574c03395b17d49149b91f5be', asset: `USDC:${USDC_TESTNET_ISSUER}`, amount: '1.0000000',
    claimants: [{ destination: S, predicate: { not: { abs_before_epoch: '1' } } }, { destination: link.publicKey(), predicate: { unconditional: true } }],
  };
  /** What counts as told on this phone, which knew of one payment before it was opened. */
  const told = async () => {
    await new Promise((done) => setTimeout(done, 5));
    return JSON.parse((await AsyncStorage.getItem(NOTIFIED_MOVEMENTS_KEY))!) as string[];
  };
  const sent = (from: number) => posted.slice(from).map((tx) => tx.hash().toString('hex'));
  beforeEach(async () => {
    __resetNotifiedMovementsForTest();
    await AsyncStorage.setItem(NOTIFIED_MOVEMENTS_KEY, JSON.stringify(['before']));
  });

  it('is no news when a link is taken back, also when it was sent twice', async () => {
    await make();
    const { links: [row] } = (await links.readLinks())!;
    answers = ['fee'];
    expect(await links.takeBack(ticket(), row, quiet)).toMatchObject({ is: 'sent' });
    expect(sent(1)).toHaveLength(2);
    expect(await told()).toEqual(['before', ...sent(1)]);
  });
  it('is no news when the one who made the link opens it', async () => {
    const { url } = await make();
    expect(await taking.takeLink(refOf(url), ticket(), quiet)).toMatchObject({ is: 'sent' });
    expect(await told()).toEqual(['before', ...sent(1)]);
  });
  it('is no news when it was in an older link', async () => {
    balances = [over];
    expect(await taking.takeOldBack(ticket(), (await links.readLinks())!.old[0], quiet)).toMatchObject({ is: 'sent' });
    expect(await told()).toEqual(['before', ...sent(0)]);
    // The same with the link itself.
    balances = [over];
    open(link.publicKey(), [native('3.5000000')], { sequence: '1' });
    expect(await taking.takeLink({ network: 'testnet', secret: link.secret(), balanceId: over.id }, ticket(), quiet)).toMatchObject({ is: 'sent' });
    expect(await told()).toEqual(['before', ...sent(0)]);
  });
  it('is news when somebody else made the link', async () => {
    const { url } = await make();
    mockMe = mockTaker;
    expect(await taking.takeLink(refOf(url), ticket(T), quiet)).toMatchObject({ is: 'sent' });
    expect(await told()).toEqual(['before']);
  });
});
