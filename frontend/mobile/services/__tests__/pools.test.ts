/** Reading Stellar's pools again and again with real money, on stand-ins: what is asked for, and what stays on the page. */
import { Keypair } from '@stellar/stellar-sdk';

import { setNetwork } from '../../lib/network';
import { AQUA_MAINNET_ISSUER, EURC_MAINNET_ISSUER, USDC_MAINNET_ISSUER } from '../../shared/lib/assets';
import { poolIdOf, verifiedPoolIds } from '../../shared/lib/pools/list';
import { readPools, takeOut } from '../pools';
import { catchAll } from '../testing/http';

let mockMe = Keypair.random().publicKey();
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockMe }));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => null, getSignerSecret: async () => null, readSignerSecret: async () => null }));
const mockOut = jest.fn();
jest.mock('../../shared/lib/pools/send', () => ({ takeOutOfPool: () => mockOut() }));
jest.mock('../act', () => ({ act: async (_ticket: unknown, _told: unknown, work: () => Promise<object>) => work() }));

const XLM = { code: 'XLM', issuer: null };
const USDC = { code: 'USDC', issuer: USDC_MAINNET_ISSUER };
const AQUA = { code: 'AQUA', issuer: AQUA_MAINNET_ISSUER };
const EURC = { code: 'EURC', issuer: EURC_MAINNET_ISSUER };
type Coin = { code: string; issuer: string | null };
const named = ({ code, issuer }: Coin) => (issuer ? `${code}:${issuer}` : 'native');
const record = (a: Coin, b: Coin, [inA, inB]: [string, string]) => [poolIdOf(a, b), { id: poolIdOf(a, b), fee_bp: 30, total_shares: '1000.0000000', reserves: [{ asset: named(a), amount: inA }, { asset: named(b), amount: inB }] }] as const;
/** Two that are large enough for the list, and one that is not. */
const [main, aqua, small] = [poolIdOf(XLM, USDC), poolIdOf(XLM, AQUA), poolIdOf(XLM, EURC)];
const THERE = Object.fromEntries([record(XLM, USDC, ['90000.0000000', '10000.0000000']), record(XLM, AQUA, ['18000.0000000', '9000000.0000000']), record(XLM, EURC, ['900.0000000', '100.0000000'])]);
/** One XLM is a ninth of a dollar, and the others follow from the pools. */
const PRICES: Record<string, string> = { XLM: '0.1111111', AQUA: '0.0002222', EURC: '1.0000000' };

const MINUTE = 60_000;
let clock = Date.UTC(2026, 11, 22, 14, 5);
/** The person's shares, by pool. */
let shares: Record<string, string>;
/** What Horizon says is asked too often. */
let tooOften: (url: string) => boolean;
let asked: string[];
let stop: () => void;
/** The pools that were asked for since the last time. */
const poolsAsked = () => asked.splice(0).flatMap((url) => url.split('/liquidity_pools/')[1] ?? []);
const body = (status: number, said: unknown) => ({ status, body: JSON.stringify(said) });

beforeAll(() => setNetwork('mainnet'));
beforeEach(() => {
  // What is known stays for the next test, which starts when all are asked for again.
  clock += 10 * MINUTE;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  shares = { [main]: '3.0000000', [small]: '1.0000000' };
  tooOften = () => false;
  asked = [];
  stop = catchAll(async ({ url }) => {
    if (!url.includes('horizon')) return body(503, {});
    asked.push(url);
    if (tooOften(url)) return body(429, { status: 429, title: 'Rate Limit Exceeded' });
    if (url.includes('/order_book')) {
      const price = PRICES[new URL(url).searchParams.get('selling_asset_code') ?? 'XLM'];
      return price ? body(200, { bids: [{ price }], asks: [{ price }] }) : body(200, { bids: [], asks: [] });
    }
    const id = url.split('/liquidity_pools/')[1];
    if (id) return THERE[id] ? body(200, THERE[id]) : body(404, { status: 404 });
    const lines = Object.entries(shares).map(([liquidity_pool_id, balance]) => ({ asset_type: 'liquidity_pool_shares', liquidity_pool_id, balance }));
    return body(200, { id: mockMe, account_id: mockMe, sequence: '7', subentry_count: 6, balances: [...lines, { asset_type: 'native', balance: '100.0000000' }] });
  });
});
afterEach(() => {
  stop();
  jest.restoreAllMocks();
});

it('asks for every pair once, then only for the pools on the page, and for all again after ten minutes', async () => {
  const pairs = verifiedPoolIds('mainnet');
  const then = clock;
  const first = await readPools();
  // Money can be put into each of them, with real money too.
  expect(first.pools.map(({ id, closed }) => [id, closed])).toEqual([[main, null], [aqua, null], [small, null]]);
  expect(poolsAsked().sort()).toEqual([...pairs].sort());

  clock += MINUTE / 2;
  const second = await readPools();
  expect(second.pools).toEqual(first.pools);
  expect(asked.length).toBeLessThan(10);
  expect(poolsAsked().sort()).toEqual([main, aqua, small].sort());

  // One that did not answer is asked for again, whoever is in it. Nobody is in the small one now.
  shares = {};
  tooOften = (url) => url.endsWith(aqua);
  expect(await readPools()).toMatchObject({ unread: 1, pools: [{ id: main, from: null }] });
  expect(poolsAsked().sort()).toEqual([main, aqua].sort());
  tooOften = () => false;
  expect((await readPools()).pools.map(({ id }) => id)).toEqual([main, aqua]);
  expect(poolsAsked().sort()).toEqual([main, aqua].sort());

  clock = then + 9 * MINUTE;
  await readPools();
  expect(poolsAsked().sort()).toEqual([main, aqua].sort());
  clock = then + 10 * MINUTE;
  await readPools();
  expect(poolsAsked().sort()).toEqual([...pairs].sort());
});

const yours = ({ pools }: Awaited<ReturnType<typeof readPools>>) => pools.flatMap(({ id, mine, from }) => (mine ? [{ id, amounts: mine.amounts, from }] : []));

it('keeps a pool that the person is in as it last answered, with its time, and asks nothing twice', async () => {
  const then = clock;
  const before = yours(await readPools());
  expect(before).toMatchObject([{ id: main, from: null }, { id: small, from: null }]);
  asked.length = 0;

  tooOften = (url) => url.endsWith(main) || url.endsWith(small) || url.includes('/order_book');
  for (clock += MINUTE; clock < then + 4 * MINUTE; clock += MINUTE) {
    const now = await readPools();
    expect(yours(now)).toEqual(before.map((pool) => ({ ...pool, from: then })));
    // Only the pool that nobody here is in is missing: without a price it is not known what it holds.
    expect(now).toMatchObject({ unread: 1, pools: [{ id: main }, { id: small }] });
    // Neither a pool nor a price is asked for a second time.
    expect(new Set(asked).size).toBe(asked.length);
    asked.length = 0;
  }
});

it('keeps a pool of theirs on the page while the account does not answer, and says nothing of what is theirs', async () => {
  const before = yours(await readPools());
  clock += MINUTE;
  tooOften = (url) => url.includes('/accounts/');
  expect(await readPools()).toMatchObject({ has: undefined, pools: [{ id: main, mine: null }, { id: aqua }, { id: small, mine: null, from: null }] });
  tooOften = (url) => url.endsWith(small);
  expect(yours(await readPools())).toEqual([before[0], { ...before[1], from: clock }]);
});

it('still knows a pool of theirs after neither it nor the account answered', async () => {
  const then = clock;
  const before = yours(await readPools());
  clock += MINUTE;
  tooOften = (url) => url.includes('/accounts/') || url.endsWith(small);
  expect(await readPools()).toMatchObject({ has: undefined, unread: 0, pools: [{ id: main }, { id: aqua }, { id: small, mine: null, from: then }] });
  tooOften = (url) => url.endsWith(small);
  expect(yours(await readPools())).toEqual([before[0], { ...before[1], from: then }]);
});

it('does not take the pools of one account for those of another', async () => {
  await readPools();
  mockMe = Keypair.random().publicKey();
  tooOften = (url) => url.includes('/accounts/');
  expect(await readPools()).toMatchObject({ has: undefined, pools: [{ id: main }, { id: aqua }] });
});

it('shows the rest when what comes for one pool names another, whether or not that one is on the page', async () => {
  shares = {};
  for (const id of ['f'.repeat(64), main]) {
    jest.replaceProperty(THERE, aqua, { ...THERE[aqua], id });
    expect(await readPools()).toMatchObject({ unread: 1, pools: [{ id: main }] });
  }
});

it('gives no pools when Horizon answers for none, after asking for each once', async () => {
  await readPools();
  asked.length = 0;
  tooOften = () => true;
  await expect(readPools()).rejects.toThrow('The pools could not be read just now.');
  expect(new Set(asked).size).toBe(asked.length);
});

it('ends a take-out with its hash, and with what to say when the 1 XLM stays locked', async () => {
  mockOut.mockResolvedValue({ hash: 'ab', stillLocked: 'It stays locked.' });
  expect(await takeOut({} as never, () => undefined)).toEqual({ hash: 'ab', value: 'It stays locked.' });
});
