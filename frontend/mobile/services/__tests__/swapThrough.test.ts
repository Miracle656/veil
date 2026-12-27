/**
 * Swap on mainnet, from the price to its end. An account, Stellar's order books, the
 * exchange's server and a node are played here. All that is between them is real, the
 * exchange's own library too.
 */
import { Account, Address, Asset, Keypair, Memo, Networks, Operation, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, xdr, type Transaction } from '@stellar/stellar-sdk';

const mockSafe = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockSafe.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockSafe.set(key, value),
  deleteItemAsync: async (key: string) => void mockSafe.delete(key),
}));
jest.mock('../../lib/passkey', () => ({ requirePasskey: async () => {}, assertWithPrf: jest.fn() }));
jest.mock('@soroswap/sdk', () => {
  // Read when lib/soroswap.ts loads, which asks for this first.
  process.env['EXPO_PUBLIC_SOROSWAP_API_KEY'] = 'x';
  return jest.requireActual('@soroswap/sdk');
});

import { hydrateNetwork, setNetwork } from '../../lib/network';
import { classicAsset } from '../../lib/swapAssets';
import { deviceStore } from '../../shared/lib/deviceStore';
import { say } from '../say';
import { formatUnits, parseUnits, readSend } from '../send';
import * as swapping from '../swap';
import { catchAll } from '../testing/http';
import { sentTrade } from '../unconfirmed';

const me = Keypair.random();
const other = Keypair.random().publicKey();
const coins = swapping.swapCoins('mainnet');
const coin = (code: string) => coins.find((one) => one.code === code)!;
const asset = (code: string) => classicAsset(coin(code));
const byContract = (id: string) => classicAsset(coins.find((one) => classicAsset(one).contractId(Networks.PUBLIC) === id)!);
const units = (text: string) => parseUnits(text)!;

/** A price as a fraction, and how much is offered at it: in the second coin by who buys the first, in the first by who sells it. */
type Offer = [n: number, d: number, amount: number];
type Book = [toBuy: Offer[], toSell: Offer[]];
/** The best offers of each book, as they stood on 26 December 2026: down to where they are worth some dollars together. */
const THAT_DAY: Record<string, Book> = {
  'USDC/XLM': [[[2000000, 231831, 15.5049489], [1666670, 193193, 17.7134576], [3449959, 400000, 9.3961574], [10000000, 1159493, 999]], [[2500000, 289487, 57.8974]]],
  'USDT0/XLM': [[[83, 10, 20.9999994], [10000000, 1410797, 300]], [[10000000, 1111113, 9.9870307]]],
  'USDY/XLM': [[[50000, 6149, 324.9989226]], [[46300000, 4631043, 25.0056317]]],
  'EURC/XLM': [[[2147483647, 237508768, 6.5598493], [45208513, 5000000, 0.0644303], [2147483647, 240344799, 101.0999612]], [[53507500, 5787207, 27.0392328]]],
  'AQUA/XLM': [[[500000, 305789127, 17.2835559], [1141774, 698386713, 52.6549554]], [[200000, 121580589, 10570.0838241], [329, 200000, 47153.9666262]]],
  'USDT0/USDC': [[[9995503, 10000000, 0.0058185], [20000, 20009, 2.3019136], [5000000, 5008329, 744.8686625]], [[2031048169, 2030797995, 541.5504011]]],
  'USDY/USDC': [[[5746111, 5000000, 91.6905346]], [[1152977, 1000000, 154.5737827]]],
  'EURC/USDC': [[[10670457, 10000000, 1], [1333807, 1250000, 6.498896]], [[5338561, 5000000, 93.7517437]]],
  'AQUA/USDC': [[[26943, 142933687, 989]], [[365271, 1916235970, 5384212.4597769]]],
  'USDY/USDT0': [[], []],
  'EURC/USDT0': [[], []],
  'AQUA/USDT0': [[], [[200000000, 1, 22.2222222], [2000000000, 1, 2.2222222]]],
  'EURC/USDY': [[], []],
  'AQUA/USDY': [[], [[5, 1, 9999.9999718], [50, 1, 1000]]],
  'AQUA/EURC': [[[1, 1250000, 2], [7, 10000000, 0.007205]], [[1, 3125, 0.804375], [1, 3000, 2370], [1, 2200, 659.99978], [9, 1000, 142943.6805667]]],
};

interface Answer { status: number; body: unknown }
interface Quoted { assetIn: string; assetOut: string; amountIn: string; amountOut: string; otherAmountThreshold: string; platform: string; rawTrade: { source_amount?: string } }
interface AskedPrice { assetIn: string; assetOut: string; amount: string; slippageBps: number; protocols: string[] }

/** The books, by the two coins in either order. Null: Stellar does not answer for them. */
let books: Record<string, Book | null>;
/** What the account holds of each coin that it has a line for. */
let lines: Record<string, string>;
let xlm: bigint;
/** What Horizon answers instead when it is asked for the account. Zero: nothing at all, ever. */
let unread: number | null;
let posted: Transaction[];
/** What a node was sent. */
let called: Transaction[];
/** What Horizon answers when a swap is sent. */
let swapped: Answer;
/** Whether the answer gets lost when a coin is turned on: what is sent still goes through. */
let lost: boolean;
/** What Horizon has of a swap that went through. */
let moves: Answer[];
let quotes: (asked: AskedPrice) => Answer;
let builds: (quote: Quoted) => Answer;
/** What the network asks for a contract call, what it finds wrong with it when it is tried, and whether it goes through. */
let needs: string;
let wrong: string | null;
let goesThrough: boolean;
let asked: string[];
/** How far the phone's clock is ahead: each test begins a minute after the one before it. */
let ahead = 0;
const clock = Date.now;
let stop: () => void;

const free = () => xlm - BigInt(2 + Object.keys(lines).length) * 5_000_000n;
const line = (code: string, balance: string) => ({ asset_type: code.length > 4 ? 'credit_alphanum12' : 'credit_alphanum4', asset_code: code, asset_issuer: coin(code).issuer, balance, limit: '922337203685.4775807', selling_liabilities: '0.0000000', buying_liabilities: '0.0000000' });
const account = () => ({
  id: me.publicKey(), account_id: me.publicKey(), sequence: '100', subentry_count: Object.keys(lines).length, thresholds: {}, flags: {}, signers: [], data: {}, data_attr: {},
  balances: [...Object.entries(lines).map(([code, balance]) => line(code, balance)), { asset_type: 'native', balance: formatUnits(xlm), selling_liabilities: '0.0000000', buying_liabilities: '0.0000000' }],
});
const book = (query: URLSearchParams): Answer => {
  const [base, counter] = ['selling', 'buying'].map((side) => query.get(`${side}_asset_code`) ?? 'XLM');
  const straight = books[`${base}/${counter}`];
  const found = straight === undefined ? books[`${counter}/${base}`] : straight;
  if (!found) return { status: 503, body: {} };
  // Seen from the other coin, who buys is who sells. What is offered stays what it is.
  const [bids, asks] = straight === undefined ? [found[1], found[0]].map((side) => side.map(([n, d, amount]): Offer => [d, n, amount])) : found;
  const best = (side: Offer[]) => side.slice(0, Number(query.get('limit') ?? 20)).map(([n, d, amount]) => ({ price_r: { n, d }, price: (n / d).toFixed(7), amount: amount.toFixed(7) }));
  return { status: 200, body: { bids: best(bids), asks: best(asks) } };
};
const post = (tx: Transaction): Answer => {
  const [op] = tx.operations;
  if (op.type === 'changeTrust') {
    lines[(op.line as Asset).getCode()] = '0.0000000';
    xlm -= 100n;
  }
  if (op.type !== 'changeTrust' && swapped.status !== 200) return swapped;
  posted.push(tx);
  if (op.type === 'changeTrust' && lost) return { status: 504, body: {} };
  return { status: 200, body: { hash: tx.hash().toString('hex') } };
};
const base64 = (it: { toXDR(as: 'base64'): string }) => it.toXDR('base64');
const node = (method: string): unknown => {
  if (method === 'getLedgerEntries') {
    const entry = new xdr.AccountEntry({ accountId: me.xdrAccountId(), balance: xdr.Int64.fromString(`${xlm}`), seqNum: xdr.Int64.fromString('100') as never, numSubEntries: 0, inflationDest: null, flags: 0, homeDomain: '', thresholds: Buffer.from([1, 0, 0, 0]), signers: [], ext: new xdr.AccountEntryExt(0) });
    return { latestLedger: 1, entries: [{ key: base64(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: me.xdrAccountId() }))), xdr: base64(xdr.LedgerEntryData.account(entry)), lastModifiedLedgerSeq: 1 }] };
  }
  if (method === 'simulateTransaction' && wrong) return { latestLedger: 1, error: wrong };
  if (method === 'simulateTransaction') return { latestLedger: 1, minResourceFee: needs, transactionData: base64(new SorobanDataBuilder().setResourceFee(needs).build()), events: [], results: [{ auth: [], xdr: base64(xdr.ScVal.scvVoid()) }] };
  if (method === 'sendTransaction') {
    // The whole fee has to be free, or it is not taken.
    if (BigInt(called[called.length - 1].fee) <= free()) return { status: 'PENDING', hash: 'ab'.repeat(32), latestLedger: 1, latestLedgerCloseTime: '1' };
    const no = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult.txInsufficientBalance(), ext: new xdr.TransactionResultExt(0) });
    return { status: 'ERROR', hash: 'ab'.repeat(32), latestLedger: 1, latestLedgerCloseTime: '1', errorResultXdr: base64(no) };
  }
  const end = goesThrough ? xdr.InvokeHostFunctionResult.invokeHostFunctionSuccess(Buffer.alloc(32)) : xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped();
  const inner = [xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(end))];
  const result = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString('100'), result: goesThrough ? xdr.TransactionResultResult.txSuccess(inner) : xdr.TransactionResultResult.txFailed(inner), ext: new xdr.TransactionResultExt(0) });
  const meta = new xdr.TransactionMeta(3, new xdr.TransactionMetaV3({ ext: new xdr.ExtensionPoint(0), txChangesBefore: [], operations: [], txChangesAfter: [], sorobanMeta: null }));
  return { status: goesThrough ? 'SUCCESS' : 'FAILED', latestLedger: 1, latestLedgerCloseTime: '1', ledger: 1, createdAt: '1', applicationOrder: 1, feeBump: false, envelopeXdr: called[0].toXDR(), resultXdr: base64(result), resultMetaXdr: base64(meta) };
};

beforeAll(async () => {
  await hydrateNetwork();
  await setNetwork('mainnet');
  mockSafe.set('veil_signer_secret_mainnet', me.secret());
});
beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(Date, 'now').mockImplementation(() => clock() + ahead);
  ahead += 60_000;
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  [books, posted, called, asked] = [{ ...THAT_DAY }, [], [], []];
  // 0.6 XLM of it is free.
  [lines, xlm] = [{ USDC: '3.8000000', USDT0: '0.2000000' }, 26_000_000n];
  [unread, lost] = [null, false];
  [swapped, moves] = [{ status: 200, body: null }, [{ status: 200, body: { _embedded: { records: [] } } }]];
  [needs, wrong, goesThrough] = ['50000', null, true];
  builds = inBooks;
  stop = catchAll(async ({ method, url, body }) => {
    const { host, pathname, searchParams } = new URL(url);
    asked.push(`${method} ${pathname}`);
    if (unread === 0 && pathname.startsWith('/accounts/')) await new Promise(() => {});
    const answer = ((): Answer => {
      if (host === 'api.soroswap.finance') return pathname === '/quote' ? quotes(JSON.parse(body!)) : builds(JSON.parse(body!).quote);
      if (pathname === '/order_book') return book(searchParams);
      if (pathname.endsWith('/operations')) return moves.length > 1 ? moves.shift()! : moves[0];
      if (pathname.startsWith('/accounts/')) return unread ? { status: unread, body: { status: unread } } : { status: 200, body: account() };
      if (method === 'POST' && pathname === '/transactions') return post(TransactionBuilder.fromXDR(new URLSearchParams(body ?? '').get('tx')!, Networks.PUBLIC) as Transaction);
      if (method !== 'POST') return { status: 404, body: { status: 404 } };
      const { id, method: name, params } = JSON.parse(body!) as { id: number; method: string; params: { transaction: string } };
      if (name === 'sendTransaction') called.push(TransactionBuilder.fromXDR(params.transaction, Networks.PUBLIC) as Transaction);
      return { status: 200, body: { jsonrpc: '2.0', id, result: node(name) } };
    })();
    return { status: answer.status, body: typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body) };
  });
});
afterEach(() => {
  stop();
  jest.restoreAllMocks();
});

// ── The exchange ──

/** Its answer for a price, as its pages have it: what comes back is without its own 0.1%. */
const at = (out: string, platform = 'sdex') => ({ assetIn, assetOut, amount, slippageBps }: AskedPrice): Answer => {
  const [pays, gets] = [BigInt(amount), units(out)];
  const least = (gets * BigInt(10_000 - slippageBps)) / 10_000n;
  const body = { assetIn, assetOut, amountIn: amount, amountOut: `${gets}`, otherAmountThreshold: `${least}`, tradeType: 'EXACT_IN', platform, routePlan: [] };
  return { status: 201, body: { ...body, rawTrade: platform === 'sdex' ? { source_amount: formatUnits(pays - pays / 1_000n), destination_amount: out, path: [] } : { amountIn: amount, amountOutMin: `${least}`, path: [assetIn, assetOut] } } };
};
const NO_WAY = { status: 400, body: { statusCode: 400, message: 'No path found' } };
const BUSY = { status: 503, body: { statusCode: 503, message: 'Routing unavailable' } };
const STALE = { status: 409, body: { statusCode: 409, message: 'Quote stale' } };
const ready = (operations: xdr.Operation[], memo: Memo = Memo.none()): Answer => {
  const builder = new TransactionBuilder(new Account(me.publicKey(), '7'), { fee: '100', networkPassphrase: Networks.PUBLIC });
  operations.forEach((one) => builder.addOperation(one));
  return { status: 201, body: { xdr: builder.addMemo(memo).setTimeout(60).build().toXDR(), action: '', description: '' } };
};
/** A swap through Stellar's own exchange, with its fee beside it. */
const inBooks = ({ assetIn, assetOut, amountIn, otherAmountThreshold, rawTrade }: Quoted): Answer => {
  const through = units(rawTrade.source_amount!);
  return ready([
    Operation.pathPaymentStrictSend({ destination: me.publicKey(), sendAsset: byContract(assetIn), sendAmount: formatUnits(through), destAsset: byContract(assetOut), destMin: formatUnits(BigInt(otherAmountThreshold)), path: [] }),
    Operation.payment({ destination: other, asset: byContract(assetIn), amount: formatUnits(BigInt(amountIn) - through) }),
  ], Memo.text('SoroswapAggregator'));
};
/** The same, inside a transaction of somebody else's that pays the fee. */
const wrapped = (quote: Quoted): Answer => {
  const { xdr: inner } = inBooks(quote).body as { xdr: string };
  const tx = TransactionBuilder.fromXDR(inner, Networks.PUBLIC) as Transaction;
  return { status: 201, body: { xdr: TransactionBuilder.buildFeeBumpTransaction(other, '1000', tx, Networks.PUBLIC).toXDR() } };
};
const ROUTER = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH';
/** A swap through a contract, with what the account allows it to move. */
const byCall = (contract = ROUTER) => ({ assetIn, assetOut, amountIn, otherAmountThreshold }: Quoted): Answer => {
  const amount = (value: string) => nativeToScVal(BigInt(value), { type: 'i128' });
  const args = [amount(amountIn), amount(otherAmountThreshold), nativeToScVal([new Address(assetIn), new Address(assetOut)]), new Address(me.publicKey()).toScVal(), nativeToScVal(1_800_000_000n, { type: 'u64' })];
  const call = (of: string, name: string, given: xdr.ScVal[], below: xdr.SorobanAuthorizedInvocation[] = []) =>
    new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(of).toScAddress(), functionName: name, args: given })), subInvocations: below });
  const move = call(assetIn, 'transfer', [new Address(me.publicKey()).toScVal(), new Address(contract).toScVal(), amount(amountIn)]);
  const auth = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: call(contract, 'swap_exact_tokens_for_tokens', args, [move]) });
  return ready([Operation.invokeContractFunction({ contract, function: 'swap_exact_tokens_for_tokens', args, auth: [auth] })]);
};

// ── The person ──

const nothing = () => {};
const priceOf = (from: string, to: string, pays: string) => swapping.readPrice({ account: me.publicKey(), from: coin(from), to: coin(to), pays: units(pays) });
/** The same price, looked at for longer than it is good for. */
const later = (price: swapping.Price): swapping.Price => {
  ahead += 31_000;
  return price;
};
const steps = () => posted.map(({ operations }) => operations[0].type);

describe('what a swap loses against the market price', () => {
  it.each([
    ['XLM', 'USDT0', '10', '1.1594828'],
    ['USDT0', 'XLM', '0.2', '1.7214790'],
    ['XLM', 'USDY', '10', '1.0057633'],
    ['XLM', 'EURC', '10', '1.0860810'],
    ['USDC', 'XLM', '1', '8.62'],
    ['USDC', 'AQUA', '3.8', '19935.0528402'],
    ['EURC', 'AQUA', '5', '27988.9610775'],
  ])('%s to %s, at the price of that day, is offered: it loses less than half a percent', async (from, to, pays, out) => {
    quotes = at(out);
    const price = await priceOf(from, to, pays);
    expect(price).toMatchObject({ gets: units(out), refuse: null, warn: null });
    expect(price.costs).toBeLessThan(0.5);
  });

  it('half the market price is refused, with how much worse it is', async () => {
    quotes = at('4.3');
    const price = await priceOf('USDC', 'XLM', '1');
    expect(price.costs).toBeCloseTo(50.18, 2);
    expect(price.refuse).toMatch(/50\.18% worse than the market price.*nothing was sent/i);
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'refused', message: price.refuse });
    expect(posted).toHaveLength(0);
  });

  it('from 2% on it is warned about, and above 5% it is not made', async () => {
    const loses = async (out: string) => {
      quotes = at(out);
      return priceOf('USDC', 'XLM', '1');
    };
    expect(await loses('8.47')).toMatchObject({ warn: null, refuse: null });
    expect(await loses('8.44')).toMatchObject({ warn: expect.stringContaining('2.20% less than at the market price'), refuse: null });
    expect(await loses('8.21')).toMatchObject({ warn: expect.stringContaining('4.87%'), refuse: null });
    expect(await loses('8.19')).toMatchObject({ warn: null, refuse: expect.stringContaining('5.10%') });
  });

  it('an offer of next to nothing does not move the market price, however far off it stands', async () => {
    // A hundredth of a cent: USDY for a fifth less XLM than anybody else wants for it, close to what is paid for one.
    const [toBuy, toSell] = THAT_DAY['USDY/XLM'];
    books['USDY/XLM'] = [toBuy, [[100000, 12297, 0.0001], ...toSell]];
    quotes = at('0.867');
    expect(await priceOf('USDC', 'USDY', '1')).toMatchObject({ costs: expect.closeTo(0.2, 1), warn: null, refuse: null });
    quotes = at('0.9');
    expect(await priceOf('USDY', 'USDC', '1')).toMatchObject({ refuse: expect.stringContaining('21.81% worse') });
    // The same in a book that nobody uses, on both sides: it does not hide that a third is missing.
    books['EURC/USDT0'] = [[[711, 1000, 0.0001]], [[712, 1000, 0.0001]]];
    quotes = at('0.7115');
    expect(await priceOf('EURC', 'USDT0', '1')).toMatchObject({ refuse: expect.stringContaining('33.3') });
  });

  it.each([['XLM', 50], ['AQUA', 25_000], ['EURC', 5]])('small offers of %s count from where they are %s together, which is about five dollars', async (code, enough) => {
    quotes = at('0.99');
    // Who buys the dollar gives one for it, then a hundredth less. Who sells one wants a hundredth more, and has five.
    const costs = async (first: number, second: number, sold = 5) => {
      [books, ahead] = [{ [`USDC/${code}`]: [[[100, 100, first], [99, 100, second]], [[101, 100, sold]]] }, ahead + 31_000];
      return (await priceOf('USDC', code, '1')).costs;
    };
    expect(await costs(enough / 2, enough / 2)).toBeCloseTo(1, 5);
    expect(await costs(enough / 2, enough / 2 - 0.001)).toBeNull();
    expect(await costs(enough / 2, enough / 2, 4.999)).toBeNull();
  });

  it('is not known for a price that is far better: then it is not the market price, or not a price', async () => {
    for (const [out, costs] of [['8.8', 0], ['9.05', 0], ['9.08', null], ['862', null]] as const) {
      quotes = at(out);
      expect(await priceOf('USDC', 'XLM', '1')).toMatchObject({ costs, warn: null, refuse: null });
    }
  });

  it('says that a smaller sum may do better, and not where it is small already', async () => {
    const says = async (out: string, pays: string, from = 'USDC', to = 'XLM') => {
      quotes = at(out);
      const { warn, refuse } = await priceOf(from, to, pays);
      return `${warn ?? refuse}`;
    };
    expect(await says('4.3', '1')).toMatch(/^This price is 50\.18% worse than the market price, so Veil does not swap at it\. Nothing was sent\.$/);
    expect(await says('844', '100')).toMatch(/^You get 2\.20% less than at the market price\. A smaller sum may get a better price\.$/);
    // Below about five dollars, in the coin that is paid.
    expect(await says('5.6', '50', 'XLM', 'USDC')).toMatch(/3\.34% less than at the market price\. A smaller sum may get a better price\.$/);
    expect(await says('5.48', '49', 'XLM', 'USDC')).toMatch(/3\.48% less than at the market price\.$/);
  });

  it('reads only the books that can say something, each once', async () => {
    const read = async (from: string, to: string) => {
      [asked, ahead] = [[], ahead + 60_000];
      quotes = at('1');
      await priceOf(from, to, '1');
      return asked.filter((one) => one.includes('/order_book')).length;
    };
    expect([await read('XLM', 'USDC'), await read('XLM', 'USDY'), await read('EURC', 'AQUA')]).toEqual([1, 3, 6]);
  });

  it('a book that was read serves the next sums too, for as long as a price is good for', async () => {
    quotes = at('8.62');
    const read = async (pays: string) => {
      expect((await priceOf('USDC', 'XLM', pays)).costs).not.toBeNull();
      return asked.filter((one) => one.includes('/order_book')).length;
    };
    expect([await read('1'), await read('1.5')]).toEqual([1, 1]);
    ahead += 31_000;
    expect(await read('2')).toBe(2);
    // The phone's clock is set back by a day.
    ahead -= 86_400_000;
    expect(await read('2.5')).toBe(3);
  });

  it('a book that could not be read is asked for again with the next price', async () => {
    quotes = at('8.62');
    books = {};
    expect((await priceOf('USDC', 'XLM', '1')).costs).toBeNull();
    books = THAT_DAY;
    expect((await priceOf('USDC', 'XLM', '1')).costs).toBeCloseTo(0.12, 2);
  });

  it('is not known where no way has offers close enough to each other, and that is no reason to refuse', async () => {
    // A swap at the best offer there is. With the two 4% apart it is nearly 2% from the middle, where the warning begins.
    quotes = at('8.3333333');
    const read = async (now: typeof books) => {
      [books, ahead] = [now, ahead + 31_000];
      return priceOf('USDC', 'XLM', '1');
    };
    expect(await read({ 'USDC/XLM': [[[100, 12, 900]], [[1039, 120, 100]]] })).toMatchObject({ costs: expect.closeTo(1.91, 2), warn: null });
    expect(await read({ 'USDC/XLM': [[[100, 12, 900]], [[1041, 120, 100]]] })).toMatchObject({ costs: null, warn: null, refuse: null });
    expect(await read({ 'USDC/XLM': [[], [[100, 12, 100]]] })).toMatchObject({ costs: null, refuse: null });
    expect(await read({})).toMatchObject({ costs: null, refuse: null });
  });
});

describe('a coin that is new to the account', () => {
  it('is one that it has no line for: one with nothing on it counts, and what the wallet’s own contract can hold does not', async () => {
    lines = { EURC: '0.0000000', USDT0: '1.0000000' };
    mockSafe.set('invisible_wallet_address_mainnet', StrKey.encodeContract(Buffer.alloc(32, 3)));
    const now = (await readSend())!;
    mockSafe.delete('invisible_wallet_address_mainnet');
    expect(now.wallet).not.toBeNull();
    expect(now.lines.sort()).toEqual([`EURC:${coin('EURC').issuer}`, `USDT0:${coin('USDT0').issuer}`]);
    expect(now.coins.map(({ code }) => code)).toEqual(['XLM', 'USDT0']);
  });

  it('is turned on, and then the swap is made', async () => {
    quotes = at('0.867');
    expect(await swapping.swap(await priceOf('USDC', 'USDY', '1'), nothing)).toMatchObject({ is: 'sent' });
    expect(steps()).toEqual(['changeTrust', 'pathPaymentStrictSend']);
  });

  it('is not turned on for a price that has moved, also when it was looked at only just now', async () => {
    quotes = at('0.867');
    const price = await priceOf('USDC', 'USDY', '1');
    quotes = at('0.858');
    for (const shown of [() => price, () => later(price)]) {
      expect(await swapping.swap(shown(), nothing)).toMatchObject({ is: 'refused', message: expect.stringMatching(/price has moved.*nothing was sent/i) });
    }
    expect(posted).toHaveLength(0);
  });

  it('is not turned on when the exchange is busy, or has no way any more', async () => {
    quotes = at('0.867');
    const price = await priceOf('USDC', 'USDY', '1');
    for (const no of [BUSY, NO_WAY]) {
      quotes = () => no;
      expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'refused', message: expect.stringMatching(/nothing was sent/i) });
    }
    expect(posted).toHaveLength(0);
  });

  it('is not turned on when the XLM does not reach for that and the swap, and how much it takes is said', async () => {
    quotes = at('0.867');
    const price = await priceOf('USDC', 'USDY', '1');
    xlm = 25_999_999n;
    expect(free()).toBe(5_999_999n);
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'refused', message: expect.stringMatching(/needs 0\.6 XLM.*nothing was sent/i) });
    expect(posted).toHaveLength(0);
    xlm += 1n;
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'sent' });
  });

  it('is not turned on when what is paid is not there any more', async () => {
    quotes = at('0.867');
    const price = await priceOf('USDC', 'USDY', '1');
    lines.USDC = '0.9999999';
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'refused', message: expect.stringMatching(/USDC.*nothing was sent/i) });
    expect(posted).toHaveLength(0);
  });

  const TURNED_ON = 'USDY is turned on now, and 0.5 XLM of yours is set aside for it.';
  it.each([
    ['the exchange is busy when it is built', () => (builds = () => BUSY)],
    ['the exchange has a new price', () => (builds = () => STALE)],
    ['what comes back is not what was shown', () => (builds = () => ready([Operation.payment({ destination: other, asset: asset('USDC'), amount: '1' })]))],
    ['the ledger does not take it', () => (swapped = { status: 400, body: { status: 400, extras: { result_codes: { transaction: 'tx_failed', operations: ['op_under_dest_min', 'op_success'] } } } })],
  ])('turned on, and then no swap, because %s: it says that the coin is on now', async (_, goesWrong) => {
    quotes = at('0.867');
    const price = await priceOf('USDC', 'USDY', '1');
    goesWrong();
    const ended = await swapping.swap(price, nothing);
    expect(ended).toMatchObject({ is: 'refused', message: expect.stringContaining(TURNED_ON) });
    expect((ended as { message: string }).message).not.toMatch(/nothing was sent/i);
    expect(steps()).toEqual(['changeTrust']);
    // It is on now, so from here on nothing is said of it.
    [builds, swapped] = [() => BUSY, { status: 200, body: null }];
    expect(await swapping.swap(price, nothing)).toMatchObject({ message: expect.not.stringContaining('turned on') });
  });
});

it('a coin whose turning on nobody confirmed: no swap is made, and what became of the coin and of the 0.5 XLM is said', async () => {
  quotes = at('0.867');
  const price = await priceOf('USDC', 'USDY', '1');
  lost = true;
  expect(await swapping.swap(price, nothing)).toEqual({ is: 'refused', message: 'Stellar did not answer in time, so nothing was swapped. USDY may be turned on now. Then 0.5 XLM of yours is set aside for it. Try again in a moment.' });
  expect(steps()).toEqual(['changeTrust']);
  // The next press looks for itself, and finds that it is on.
  expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'sent' });
  expect(steps()).toEqual(['changeTrust', 'pathPaymentStrictSend']);
});

it.each<[string, string, string, string, () => void]>([
  ['Stellar does not say whether the coin is on', 'USDY', '0.867', 'sdex', () => (unread = 503)],
  ['Stellar does not say what the account sent last', 'XLM', '8.62', 'sdex', () => (unread = 503)],
  ['a contract does not run when it is tried', 'XLM', '8.62', 'router', () => ([builds, wrong] = [byCall(), 'HostError: Error(WasmVm, InvalidAction)'])],
  ['what comes back is wrapped in another transaction', 'XLM', '8.62', 'sdex', () => (builds = wrapped)],
])('whatever goes wrong before it is sent, it says that nothing was: %s', async (_, to, out, platform, goesWrong) => {
  quotes = at(out, platform);
  const price = await priceOf('USDC', to, '1');
  goesWrong();
  const ended = (await swapping.swap(price, nothing)) as { is: string; message: string };
  expect(ended.is).toBe('refused');
  expect(ended.message).toMatch(/nothing (was (sent|swapped)|moved)/i);
  expect(ended.message).not.toMatch(/passkey|fee-bump|envelope|simulate/i);
  expect([...posted, ...called]).toHaveLength(0);
});

it('the XLM that is said to be needed is what the swap then asks for', async () => {
  quotes = at('0.9995');
  const price = await priceOf('USDC', 'USDT0', '1');
  expect(formatUnits(swapping.xlmNeeded(false))).toBe('0.02');
  xlm += swapping.xlmNeeded(false) - free() - 1n;
  expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'refused' });
  expect(posted).toHaveLength(0);
  xlm += 1n;
  expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'sent' });
});

describe('a price that has moved', () => {
  it('is put in the place of the old one, and the next press goes through at it', async () => {
    quotes = at('8.62');
    const price = await priceOf('USDC', 'XLM', '1');
    quotes = at('8.5');
    const moved = jest.fn();
    expect(await swapping.swap(later(price), nothing, moved)).toMatchObject({ is: 'refused', message: expect.stringMatching(/price has moved.*nothing was sent.*new price/i) });
    expect(posted).toHaveLength(0);
    const [[now]] = moved.mock.calls as [[swapping.Price]];
    expect(now).toMatchObject({ gets: units('8.5'), least: units('8.4575'), costs: expect.closeTo(1.51, 2) });
    expect(await swapping.swap(now, nothing, moved)).toMatchObject({ is: 'sent' });
    expect(moved).toHaveBeenCalledTimes(1);
    expect(posted[0].operations[0]).toMatchObject({ destMin: '8.4575000' });
  });

  it.each([
    ['the exchange says so when it is built', () => (builds = () => STALE), /nothing was sent.*new price/i],
    ['it moved on the way to the ledger', () => (swapped = { status: 400, body: { status: 400, extras: { result_codes: { transaction: 'tx_failed', operations: ['op_under_dest_min', 'op_success'] } } } }), /did not go through.*only the network fee was taken.*new price/i],
  ])('is shown too when %s', async (_, goesWrong, says) => {
    quotes = at('8.62');
    const price = await priceOf('USDC', 'XLM', '1');
    quotes = at('8.6');
    goesWrong();
    const moved = jest.fn();
    expect(await swapping.swap(price, nothing, moved)).toMatchObject({ is: 'refused', message: expect.stringMatching(says) });
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ gets: units('8.6') }));
  });

  it.each([7, 507])('is shown too when the contract finds that too little would come back (%s)', async (code) => {
    quotes = at('8.62', 'router');
    const price = await priceOf('USDC', 'XLM', '1');
    quotes = at('8.6', 'router');
    [builds, wrong] = [byCall(), `HostError: Error(Contract, #${code})\n\nEvent log (newest first):`];
    const moved = jest.fn();
    expect(await swapping.swap(price, nothing, moved)).toMatchObject({ is: 'refused', message: 'The price has moved, so nothing was sent. This is the new price now. Press again to swap at it.' });
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ gets: units('8.6') }));
  });

  it('is one too when the market has moved and the exchange has not', async () => {
    quotes = at('8.62');
    const price = await priceOf('USDC', 'XLM', '1');
    // A tenth more XLM for the same dollar.
    books['USDC/XLM'] = [[[9_490_000, 1_000_000, 900]], [[9_500_000, 1_000_000, 100]]];
    const moved = jest.fn();
    expect(await swapping.swap(later(price), nothing, moved)).toMatchObject({ is: 'refused', message: expect.stringMatching(/price has moved.*nothing was sent/i) });
    expect(posted).toHaveLength(0);
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ refuse: expect.stringContaining('9.22%') }));
  });

  it('is not offered when it costs too much, or when there is none', async () => {
    quotes = at('8.62');
    const price = await priceOf('USDC', 'XLM', '1');
    quotes = at('4.3');
    const moved = jest.fn();
    expect(await swapping.swap(later(price), nothing, moved)).toMatchObject({ is: 'refused', message: expect.not.stringMatching(/press/i) });
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ refuse: expect.stringContaining('50.18%') }));
    let times = 0;
    quotes = (it) => (times++ ? BUSY : at('8.5')(it));
    expect(await swapping.swap(later(price), nothing, moved)).toMatchObject({ is: 'refused', message: expect.stringMatching(/nothing was sent.*try again/i) });
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it('with another fee than the one shown is a new price as well', async () => {
    quotes = at('8.62', 'router');
    const price = await priceOf('USDC', 'XLM', '1');
    quotes = at('8.62');
    const moved = jest.fn();
    expect(await swapping.swap(later(price), nothing, moved)).toMatchObject({ is: 'refused' });
    const [[now]] = moved.mock.calls as [[swapping.Price]];
    expect(now.exchangeFee).toBe('0.001 USDC, in the price');
    expect(await swapping.swap(now, nothing, moved)).toMatchObject({ is: 'sent' });
  });
});

describe('what the exchange refuses is said in Veil’s own words', () => {
  const NOW: AskedPrice = { assetIn: asset('USDC').contractId(Networks.PUBLIC), assetOut: asset('USDY').contractId(Networks.PUBLIC), amount: '10000000', slippageBps: 50, protocols: [] };
  const tellsFrom = (answer: Answer) => {
    quotes = () => answer;
    return priceOf('USDC', 'USDY', '1').then(() => 'a price', say);
  };
  it.each([
    ['no way', NO_WAY, /^There is no way from USDC .* to USDY .* just now\. /],
    ['too small a sum', { status: 400, body: { statusCode: 400, message: 'Amount too small: the fee leaves nothing to swap' } }, /sum is too small/],
    ['too many asking', { status: 429, body: { statusCode: 429, message: 'Rate limit exceeded', retryAfter: 1 } }, /too many people/i],
    ['busy', BUSY, /exchange is busy/],
    ['a page of whoever stands before it', { status: 502, body: '<html>Bad gateway</html>' }, /exchange is busy/],
    ['an amount that is none', { status: 201, body: { ...(at('0.867')(NOW).body as object), amountOut: 'NaN' } }, /exchange .* cannot be read/],
    ['less than nothing', { status: 201, body: { ...(at('0.867')(NOW).body as object), amountOut: '-8670000' } }, /exchange .* cannot be read/],
    ['a part of the smallest unit', { status: 201, body: { ...(at('0.867')(NOW).body as object), amountOut: 8.67 } }, /exchange .* cannot be read/],
    ['more than can be counted', { status: 201, body: { ...(at('0.867')(NOW).body as object), amountOut: 1e30 } }, /exchange .* cannot be read/],
    ['other coins', { status: 201, body: { ...(at('0.867')(NOW).body as object), assetOut: asset('AQUA').contractId(Networks.PUBLIC) } }, /exchange .* other coins/],
    ['anything else', { status: 400, body: { statusCode: 400, message: ['Each value in protocols must be a supported protocol'] } }, /exchange .* just now/],
  ])('%s, and the connection is not blamed', async (_, answer, words) => {
    const said = await tellsFrom(answer);
    expect(said).toMatch(words);
    expect(said).not.toMatch(/connection|path|protocol|rate limit|routing|router|route|html|integer/i);
  });

  it('the connection is spoken of when it is lost', async () => {
    quotes = () => {
      throw new (jest.requireActual('axios').AxiosError)('Network Error', 'ERR_NETWORK');
    };
    expect(await priceOf('USDC', 'USDY', '1').then(() => 'a price', say)).toMatch(/connection/);
  });

  it.each([
    ['cannot be simulated', { status: 400, body: { statusCode: 400, message: 'Simulation Failed', title: 'Simulation Failed', extra: { errorCode: 10 } } }, /exchange .* just now/],
    ['too many asking', { status: 429, body: { statusCode: 429, message: 'Rate limit exceeded' } }, /too many people/i],
    ['busy', BUSY, /exchange is busy/],
  ])('and when the swap is built: %s', async (_, answer, words) => {
    quotes = at('8.62');
    const price = await priceOf('USDC', 'XLM', '1');
    builds = () => answer;
    const ended = (await swapping.swap(price, nothing)) as { message: string };
    expect(ended.message).toMatch(words);
    expect(ended.message).toMatch(/nothing was sent/i);
    expect(ended.message).not.toMatch(/connection|simulation|rate limit|routing/i);
  });

  it('it is asked only for exchanges that are on its list', async () => {
    let named: string[] = [];
    quotes = (it) => {
      named = it.protocols;
      return at('8.62')(it);
    };
    await priceOf('USDC', 'XLM', '1');
    expect(named).toEqual(['soroswap', 'aqua', 'sdex']);
  });
});

describe('a swap through a contract', () => {
  const moved = (...changes: object[]): Answer => ({ status: 200, body: { _embedded: { records: [{ type: 'invoke_host_function', asset_balance_changes: changes }] } } });
  const usdc = line('USDC', '');
  const out = { from: me.publicKey(), to: other };
  const back = { from: other, to: me.publicKey() };
  beforeEach(() => {
    quotes = at('8.62', 'router');
    builds = byCall();
  });

  it('is made, and what came back is read from the ledger, also when that is some seconds behind', async () => {
    const price = await priceOf('USDC', 'XLM', '1');
    expect(price.exchangeFee).toBe('In the price');
    moves = [{ status: 404, body: { status: 404 } }, moved({ ...usdc, ...out, amount: '1.0000000' }, { asset_type: 'native', ...back, amount: '8.6123456' })];
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'sent', value: units('8.6123456') });
    expect(called).toHaveLength(1);
  });

  it('stays written down until what came back was read: when the app is closed before that, the next press tells of it', async () => {
    let meanwhile: ReturnType<typeof sentTrade> = null;
    const { body } = moved({ asset_type: 'native', ...back, amount: '8.6123456' });
    moves = [
      {
        get status() {
          meanwhile = sentTrade('mainnet', me.publicKey(), 'swap');
          return 200;
        },
        body,
      },
    ];
    expect(await swapping.swap(await priceOf('USDC', 'XLM', '1'), nothing)).toMatchObject({ is: 'sent', value: units('8.6123456') });
    expect(meanwhile).toMatchObject({ what: '1 USDC for XLM' });
    expect(sentTrade('mainnet', me.publicKey(), 'swap')).toBeNull();
  });

  it('gave what came to the account of that coin, known by its issuer', async () => {
    quotes = at('0.0580', 'router');
    moves = [moved({ asset_type: 'native', ...out, amount: '0.5000000' }, { ...usdc, ...back, amount: '0.0579000' }, { ...usdc, ...back, asset_issuer: other, amount: '9.0000000' }, { ...usdc, ...out, amount: '7.0000000' })];
    expect(await swapping.swap(await priceOf('XLM', 'USDC', '0.5'), nothing)).toMatchObject({ is: 'sent', value: units('0.0579') });
  });

  it('paid in XLM: when the sum and the fee are more than what is free, nothing is sent', async () => {
    quotes = at('0.0671', 'router');
    const price = await priceOf('XLM', 'USDC', '0.58');
    needs = '1000000';
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'refused', message: expect.stringMatching(/leave a little more XLM.*nothing was sent/i) });
    expect(called).toHaveLength(0);
    needs = '100000';
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'sent' });
    expect(called).toHaveLength(1);
  });

  it.each([429, 503, 0])('paid in XLM: when what is free cannot be read (%s), it is made, and the network looks itself', async (status) => {
    quotes = at('0.0579', 'router');
    const price = await priceOf('XLM', 'USDC', '0.5');
    // From here on. All that has to be known of the account is known by then.
    builds = (quote) => {
      unread = status;
      return byCall()(quote);
    };
    jest.useFakeTimers({ doNotFake: ['Date'] });
    const ended = swapping.swap(price, nothing);
    // Nobody waits longer than ten seconds for a look.
    await jest.advanceTimersByTimeAsync(10_000);
    jest.useRealTimers();
    expect(await ended).toMatchObject({ is: 'sent' });
    expect(called).toHaveLength(1);
  });

  it('into a new coin: the XLM that is asked for reaches for the fee that nearly every swap has', async () => {
    quotes = at('0.867', 'router');
    const price = await priceOf('USDC', 'USDY', '1');
    xlm += swapping.xlmNeeded(true) - free();
    // With 0.01 XLM for its place it is 0.09999, to the last digit what is left when the coin is on.
    needs = '899900';
    expect(await swapping.swap(price, nothing)).toMatchObject({ is: 'sent' });
    expect(steps()).toEqual(['changeTrust']);
    expect(called).toHaveLength(1);
  });

  it('into a new coin: when the fee is more than what is left, how much it is is said, and it is not sent', async () => {
    quotes = at('0.867', 'router');
    const price = await priceOf('USDC', 'USDY', '1');
    needs = '1000000';
    const ended = await swapping.swap(price, nothing);
    expect(ended).toMatchObject({ is: 'refused', message: expect.stringMatching(/asks for up to 0\.11 XLM.*add a little more XLM.*nothing was swapped.*USDY is turned on now/i) });
    expect(called).toHaveLength(0);
  });

  it('that fails in the ledger is told in words', async () => {
    goesThrough = false;
    expect(await swapping.swap(await priceOf('USDC', 'XLM', '1'), nothing)).toEqual({ is: 'refused', message: 'It did not go through. Nothing moved, and only the network fee was taken. Try again in a moment.' });
  });

  it('that this version does not know needs a newer Veil, and nothing is sent', async () => {
    builds = byCall(StrKey.encodeContract(Buffer.alloc(32, 7)));
    expect(await swapping.swap(await priceOf('USDC', 'XLM', '1'), nothing)).toMatchObject({ is: 'refused', message: expect.stringMatching(/Veil needs an update to swap this way.*nothing was sent/i) });
    expect(called).toHaveLength(0);
  });
});
