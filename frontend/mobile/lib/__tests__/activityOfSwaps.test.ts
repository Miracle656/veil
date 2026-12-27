/**
 * What Activity and the phone's notifications say of a swap, and of money that is paid by way of
 * another coin. Two sources tell of them, Horizon and the network's own events, and either can be
 * a look ahead of the other: the rows are the same, and nothing is told twice. The transactions
 * are as the network told of real ones; the app's own loader, feed and notifications read them.
 */
import { Address, Asset, Keypair, Networks, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';

import { CALLS, USDC, XLM, byWayOfAnotherCoin, byWayOfThreeCoins, contractCall, payment, poolMove, swapAndFriend, swapByContract, swapWithQuarter, swapWithTenth, type People, type Told, type Transfer } from '../../../wallet/lib/__tests__/fixtures/exchange';
import { processNotificationSnapshot } from '../../hooks/useNotifications';
import { catchAll } from '../../services/testing/http';
import { hydrateActivityFeed, subscribeActivityFeed, type TxRecord } from '../activityFeed';
import { NO_NAMES, saysOf } from '../activityWords';
import { AQUA_MAINNET_ISSUER } from '../assets';
import { loadHorizonActivityPage } from '../horizonActivity';
import { hydrateNetwork, setNetwork } from '../network';
import { VEIL_FEE_ACCOUNT } from '../platformFee';

const mockTold = jest.fn(async (_: { type: string; eventId: string }) => undefined);
let mockAccount = '';
jest.mock('../notifications', () => ({ fireTransferNotification: (what: { type: string; eventId: string }) => mockTold(what), routeForNotificationResponse: () => null }));
jest.mock('expo-notifications', () => ({}));
jest.mock('expo-router', () => ({ useRouter: () => ({}), useSegments: () => [] }));
jest.mock('../activity', () => ({ getFeePayerAddress: async () => mockAccount }));

const account = () => Keypair.random().publicKey();
const contract = () => StrKey.encodeContract(StrKey.decodeEd25519PublicKey(account()));

let people: People;
/** The wallet of `people.me`: their other address. */
let wallet: string;
let seen: Set<string>;
/** What each source knows. `behind`: how many ledgers the network's node that is asked for events does not have yet. */
let known: { horizon: Told[]; events: Told[]; latest: number; behind?: number };
/** What the network's nodes were asked for, by its name. */
let asked: string[];
/** Whether a node says how it is. */
let healthy: boolean;

const base64 = (value: xdr.ScVal) => value.toXDR('base64');
const amount = (units: bigint) => nativeToScVal(units, { type: 'i128' });
const noted = (what: string | bigint) => (typeof what === 'bigint' ? nativeToScVal(what, { type: 'u64' }) : xdr.ScVal.scvString(what));
const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });

/** The contract that Stellar has for a coin. */
const contractOf = (coin: string) => {
  const [code, issuer] = coin.split(':');
  return (coin === XLM ? Asset.native() : new Asset(code!, issuer)).contractId(Networks.PUBLIC);
};

/** `by` is the contract that says it, when that is not the coin's own. */
function eventsOf({ ledger, hash, at, transfers }: Told) {
  const places = new Map<number, number>();
  return transfers.map((one: Transfer & { by?: string }) => {
    const place = places.get(one.operation) ?? 0;
    places.set(one.operation, place + 1);
    return {
      type: 'contract', ledger, ledgerClosedAt: at, contractId: one.by ?? contractOf(one.coin), txHash: hash, transactionIndex: 1, operationIndex: one.operation,
      id: `${((BigInt(ledger) << 32n) + 4096n + BigInt(one.operation)).toString().padStart(19, '0')}-${String(place).padStart(10, '0')}`,
      topic: [xdr.ScVal.scvSymbol('transfer'), new Address(one.from).toScVal(), new Address(one.to).toScVal(), xdr.ScVal.scvString(one.coin)].map(base64),
      value: base64(one.noted === undefined ? amount(one.units) : xdr.ScVal.scvMap([entry('amount', amount(one.units)), entry('to_muxed_id', noted(one.noted))])),
    };
  });
}

type Ask = { id: number; method: string; params?: { startLedger?: number; endLedger?: number; filters?: { topics: string[][] }[] } };
function answer(url: string, body: string | null) {
  const { pathname, searchParams } = new URL(url);
  if (pathname.endsWith('/operations')) {
    const of = pathname.split('/')[2];
    const before = searchParams.get('cursor');
    const records = known.horizon
      .flatMap(({ operations }) => operations)
      .filter(({ from, to, source_account: source, id }) => [from, to, source].includes(of) && (!before || BigInt(id) < BigInt(before)))
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1))
      .slice(0, Number(searchParams.get('limit')));
    return { _links: { self: { href: url }, next: { href: url }, prev: { href: url } }, _embedded: { records } };
  }
  const { id, method, params } = JSON.parse(body ?? '{}') as Ask;
  asked.push(method);
  if (method === 'getHealth') return { jsonrpc: '2.0', id, ...(healthy ? { result: { status: 'healthy', latestLedger: known.latest, oldestLedger: 1, ledgerRetentionWindow: 120_960 } } : { error: { code: -32603, message: 'latency since last known ledger closed is too high' } }) };
  if (method === 'getLatestLedger') return { jsonrpc: '2.0', id, result: { id: 'a', sequence: known.latest, protocolVersion: 23 } };
  const latestLedger = known.latest - (known.behind ?? 0);
  if (params!.startLedger! > latestLedger) return { jsonrpc: '2.0', id, error: { code: -32600, message: 'startLedger must be within the ledger range' } };
  const wanted = params!.filters!.flatMap(({ topics }) => topics);
  // The ledger that is given as the end is left out.
  const events = known.events
    .filter(({ ledger }) => ledger >= params!.startLedger! && ledger < params!.endLedger! && ledger <= latestLedger)
    .flatMap(eventsOf)
    .filter(({ topic }) => wanted.some((one) => one.every((part, i) => part === '*' || part === topic[i])));
  return { jsonrpc: '2.0', id, result: { events, latestLedger, cursor: '' } };
}

const feed = () => {
  let rows: TxRecord[] = [];
  subscribeActivityFeed((next) => (rows = next))();
  return rows;
};
/** One look at the network, as Home does it every fifteen seconds. */
const look = async (now: { horizon?: Told[]; events?: Told[]; behind?: number }) => {
  known = { horizon: now.horizon ?? [], events: now.events ?? [], latest: Math.max(known.latest + 1, ...(now.events ?? []).map(({ ledger }) => ledger)), behind: now.behind };
  const page = await loadHorizonActivityPage(wallet, 25);
  hydrateActivityFeed(page.records, { merge: true });
  processNotificationSnapshot(feed(), seen, 0);
};
const says = () =>
  feed().map((tx) => {
    const { name, sum, unit, other } = saysOf(tx, { ...NO_NAMES, own: { wallet, account: people.me } }, 'mainnet');
    return [name, [sum, unit].filter(Boolean).join(' '), other ? `${other.name} ${other.value}` : null, tx.exchangeFee ? `${tx.exchangeFee.amount} ${tx.exchangeFee.asset}` : null].filter(Boolean).join(', ');
  });
const told = () => mockTold.mock.calls.map(([{ type }]) => type);

let stop: () => void;
beforeAll(async () => {
  await hydrateNetwork();
  await setNetwork('mainnet');
});
beforeEach(() => {
  people = { me: account(), exchange: account(), friend: account(), other: account(), issuer: account() };
  wallet = contract();
  mockAccount = people.me;
  seen = new Set();
  known = { horizon: [], events: [], latest: 66_000_000 };
  asked = [];
  healthy = true;
  mockTold.mockClear();
  hydrateActivityFeed([]);
  stop = catchAll(async ({ url, body }) => ({ status: 200, body: JSON.stringify(answer(url, body)) }));
});
afterEach(async () => {
  stop();
  await setNetwork('mainnet');
});

/** Both alone, then both together, and each of them a look ahead of the other. */
const ORDERS: [string, (one: Told) => { horizon?: Told[]; events?: Told[] }[]][] = [
  ['Horizon', (one) => [{ horizon: [one] }]],
  ['the events', (one) => [{ events: [one] }]],
  ['both at once', (one) => [{ horizon: [one], events: [one] }]],
  ['the events, and a look later Horizon', (one) => [{ events: [one] }, { horizon: [one], events: [one] }]],
  ['Horizon, and a look later the events', (one) => [{ horizon: [one] }, { horizon: [one], events: [one] }]],
  ['the events, then Horizon, then the events alone', (one) => [{ events: [one] }, { horizon: [one] }, { events: [one] }]],
];

describe.each(ORDERS)('told by %s', (_, looks) => {
  const show = async (one: Told) => {
    for (const now of looks(one)) await look(now);
  };

  it('is one swap, with the 0.1% beside it in the sum, and by name', async () => {
    await show(swapWithTenth(people));
    expect(says()).toEqual(['Swapped, +16,756.9687 USDC, You gave 152,277.853 XLM, 152.2779 XLM']);
    expect(told()).toEqual([]);
  });

  it('is one swap, with 0.25% beside it', async () => {
    await show(swapWithQuarter(people));
    expect(says()).toEqual(['Swapped, +80.6626 XLM, You gave 9.3736 USDC, 0.0234 USDC']);
    expect(told()).toEqual([]);
  });

  it('is one swap through a contract, which keeps its part itself', async () => {
    await show(swapByContract({ ...people, other: contract() }));
    expect(says()).toEqual(['Swapped, +2.0986 USDC, You gave 18 XLM']);
    expect(told()).toEqual([]);
  });

  it('keeps the payment to a friend that was made with a swap', async () => {
    await show(swapAndFriend(people));
    expect(says().sort()).toEqual(['Sent, −5.00 USDC', 'Swapped, +80.6626 XLM, You gave 9.3736 USDC, 0.0234 USDC']);
    expect(feed().find(({ type }) => type === 'sent')).toMatchObject({ counterparty: people.friend });
    expect(told()).toEqual(['sent']);
  });

  it.each([undefined, 'path_payment_strict_receive'])('has what arrived, and from whom, when somebody pays by way of another coin (%s)', async (kind) => {
    await show(byWayOfAnotherCoin({ ...people, from: people.friend, to: people.me }, undefined, kind));
    expect(says()).toEqual(['Unknown token, +24.6443 USDZ']);
    expect(feed()[0]).toMatchObject({ counterparty: people.friend, coin: `USDZ:${people.issuer}` });
    expect(told()).toEqual([]);
  });

  it.each([undefined, 'path_payment_strict_receive'])('has what left, and who got it, when the person pays by way of another coin (%s)', async (kind) => {
    await show(byWayOfAnotherCoin({ ...people, from: people.me, to: people.friend }, undefined, kind));
    expect(says()).toEqual(['Sent, −22.82 EURZ']);
    expect(feed()[0]).toMatchObject({ counterparty: people.friend, coin: `EURZ:${people.issuer}` });
    expect(told()).toEqual(['sent']);
  });

  it('counts what only passed through on the way for nothing', async () => {
    const [me, friend] = [people.me, people.friend];
    await show(byWayOfThreeCoins({ ...people, from: me, to: friend }));
    await show(byWayOfThreeCoins({ ...people, from: friend, to: me }, 66_000_601));
    await show(byWayOfThreeCoins({ ...people, from: me, to: me }, 66_000_602));
    expect(says().sort()).toEqual(['Sent, −10,005 BTCZ', 'Swapped, +88.6316 ZARZ, You gave 10,005 BTCZ', 'Unknown token, +88.6316 ZARZ']);
    expect(feed().find(({ type }) => type === 'swapped')).toMatchObject({ coin: `BTCZ:${people.issuer}`, destCoin: `ZARZ:${people.issuer}` });
    expect(told()).toEqual(['sent']);
  });

  // The sums of the first two are those of real calls.
  it.each([
    ['one swap, with every part of what came', CALLS.inParts, ['Swapped, +2,363.2297 XLM, You gave 274.5154 USDC'], []],
    ['one payment, with all that it took, when a friend got another coin for it', CALLS.paysInAnotherCoin, ['Sent, −4,822.8997 XLM'], ['sent']],
    ['one swap, without what was given back', CALLS.givesBack, ['Swapped, +2.0986 USDC, You gave 17.5 XLM'], []],
    ['a row for each coin when it took two for one', CALLS.takesTwoForOne, ['Sent, −18 XLM', 'Received, +2.0986 USDC', 'Sent, −3 AQUA'], []],
    ['a row for each coin when it gave two for one', CALLS.givesTwoForOne, ['Sent, −18 XLM', 'Received, +2.0986 USDC', 'Received, +3 AQUA'], []],
    ['a row for each coin when it only took two', CALLS.putsInTwo, ['Sent, −100.00 USDC', 'Sent, −800 XLM'], ['sent']],
    ['a row for each who was paid', CALLS.paysThree, ['Sent, −6.00 USDC', 'Sent, −3.00 USDC', 'Sent, −2.00 USDC'], ['sent']],
    ['a row for a friend who got a part of what came', CALLS.swapsAndPays, ['Sent, −18 XLM', 'Received, +2.0986 USDC', 'Sent, −2.00 USDC'], []],
    ['a row for where it came from, and one for where it went', CALLS.movesOn, ['Received, +0.2108 USDC', 'Sent, −0.2108 USDC'], []],
    ['both ways of what went and came back', CALLS.givesAllBack, ['Sent, −4.4812 XLM', 'Received, +4.4812 XLM'], []],
  ])('is %s, in a contract call', async (_, moves, rows, news) => {
    const all = { ...people, other: contract(), issuer: AQUA_MAINNET_ISSUER };
    await show(contractCall(people.me, moves(all)));
    expect(says()).toEqual(rows);
    expect(told()).toEqual(news);
    expect(feed().filter(({ type }) => type === 'sent').map(({ counterparty }) => counterparty)).not.toContain(people.me);
    if (moves === CALLS.paysInAnotherCoin) expect(feed()[0]).toMatchObject({ counterparty: people.friend });
  });

  it('is a row for each address of a shop that one contract call paid', async () => {
    await show(contractCall(people.me, [7n, 104n].map((noted) => ({ from: people.me, to: people.friend, coin: USDC, units: noted * 10_000_000n, noted }))));
    expect(says()).toEqual(['Sent, −7.00 USDC', 'Sent, −104.00 USDC']);
    expect(feed().map(({ numbered }) => numbered)).toEqual(['7', '104']);
  });

  it('is told as moved, by the events, when it only went from one address of the person’s to the other', async () => {
    const moved = { from: wallet, to: people.me, coin: XLM, units: 30_000_000n };
    const both = looks(contractCall(people.me, [moved]));
    for (const now of both) await look(now);
    expect(says()).toEqual(both.some(({ events }) => events) ? ['Moved, 3 XLM'] : []);
    // Beside a payment it is how that was paid.
    hydrateActivityFeed([]);
    await show(contractCall(people.me, [moved, { from: people.me, to: people.friend, coin: XLM, units: 20_000_000n }], 66_000_701));
    expect(says().filter((row) => row !== 'Moved, 3 XLM')).toEqual(['Sent, −2 XLM']);
  });

  it.each([
    ['in', 'Put into a pool, −1.6334 XLM, And 999.9999 AQUA'],
    ['out', 'Took out of a pool, +4.1055 XLM, And 2,499.2962 AQUA'],
  ] as const)('is one row for the two coins of a pool (%s)', async (way, row) => {
    await show(poolMove({ ...people, issuer: AQUA_MAINNET_ISSUER }, StrKey.encodeLiquidityPool(Buffer.alloc(32, 7)), way));
    expect(says()).toEqual([row]);
    expect(feed()[0]).toMatchObject({ coin: XLM, destCoin: `AQUA:${AQUA_MAINNET_ISSUER}` });
    expect(told()).toEqual([]);
  });
});

describe('what is beside a swap', () => {
  /** The swap of 9.350129 USDC with a payment of this many units in the place of the exchange's fee. */
  const beside = (units: bigint, more: { to?: string; coin?: string; before?: boolean } = {}): Told => {
    const { to = people.exchange, coin = USDC, before = false } = more;
    const one = swapWithQuarter(people);
    const [swap, fee] = one.operations;
    const paid = { ...payment(people.me, to, coin, units), created_at: fee.created_at, transaction_hash: fee.transaction_hash };
    const [first, second] = before ? [paid, swap] : [swap, paid];
    return {
      ...one,
      operations: [{ ...first, id: swap.id, paging_token: swap.id }, { ...second, id: fee.id, paging_token: fee.id }],
      transfers: one.transfers.map((leg) => (leg.operation === 1 ? { operation: before ? 0 : 1, from: people.me, to, coin, units } : { ...leg, operation: before ? 1 : 0 })),
    };
  };
  const both = async (one: Told) => {
    await look({ events: [one] });
    const first = says().sort();
    await look({ horizon: [one], events: [one] });
    expect(says().sort()).toEqual(first);
    return first;
  };

  it.each([false, true])('is its fee up to half a percent of what was given in all (before the swap: %s)', async (before) => {
    // 9.350129 and 0.0469855 are 9.3971145: half a percent of that is 0.0469855.
    expect(await both(beside(469_855n, { before }))).toEqual(['Swapped, +80.6626 XLM, You gave 9.3971 USDC, 0.047 USDC']);
    expect(told()).toEqual([]);
  });

  it('is a payment of its own above that', async () => {
    expect(await both(beside(469_856n))).toEqual(['Sent, −0.047 USDC', 'Swapped, +80.6626 XLM, You gave 9.3501 USDC']);
    expect(told()).toEqual(['sent']);
  });

  it('is a payment of its own in another coin', async () => {
    expect(await both(beside(1_000n, { coin: XLM }))).toEqual(['Sent, −0.0001 XLM', 'Swapped, +80.6626 XLM, You gave 9.3501 USDC']);
    expect(told()).toEqual(['sent']);
  });

  it('is a payment of its own in a coin that has only the name of the one that was swapped', async () => {
    expect(await both(beside(234_339n, { coin: `USDC:${people.issuer}` }))).toEqual(['Sent, −0.0234 Unknown token', 'Swapped, +80.6626 XLM, You gave 9.3501 USDC']);
    expect(told()).toEqual(['sent']);
  });

  it('is Veil’s own fee when it went to Veil', async () => {
    expect(await both(beside(20_000n, { to: VEIL_FEE_ACCOUNT }))).toEqual(['Swapped, +80.6626 XLM, You gave 9.3501 USDC', 'Veil’s fee, −0.002 USDC']);
    expect(feed().find(({ type }) => type === 'swapped')).toMatchObject({ veilFee: { amount: '0.002', asset: 'USDC' } });
  });

  it.each([false, true])('is one fee for one swap: a small payment to a friend stays (before the swap: %s)', async (before) => {
    const one = swapAndFriend(people, undefined, 100_000n);
    if (before) {
      const [swap, fee, friend] = one.operations;
      const place = ({ id, paging_token }: typeof swap) => ({ id, paging_token });
      one.operations = [{ ...friend, ...place(swap) }, { ...swap, ...place(fee) }, { ...fee, ...place(friend) }];
      one.transfers = [2, 0, 1].flatMap((was, operation) => one.transfers.filter((leg) => leg.operation === was).map((leg) => ({ ...leg, operation })));
    }
    expect(await both(one)).toEqual(['Sent, −0.01 USDC', 'Swapped, +80.6626 XLM, You gave 9.3736 USDC, 0.0234 USDC']);
    expect(feed().find(({ type }) => type === 'sent')).toMatchObject({ counterparty: people.friend });
  });

  it('says that a fee is there when it is too small to show', async () => {
    expect(await both(beside(100n))).toEqual(['Swapped, +80.6626 XLM, You gave 9.3501 USDC, < 0.0001 USDC']);
  });
});

describe('a payment to the wallet’s own address, which the events alone know', () => {
  const paid = (ledger: number): Told => ({ ...swapByContract(people, ledger), operations: [], transfers: [{ operation: 0, from: people.friend, to: wallet, coin: USDC, units: 2_500_000_000n }] });
  const isThere = () => {
    expect(says()).toEqual(['Received, +250.00 USDC']);
    expect(told()).toEqual(['received']);
  };

  // Breaks: money that came in with the last ledger of a look is not on the list, and is never told.
  it.each([0, 1])('is there when it came with the last ledger of a look (after %s others)', async (before) => {
    for (let i = 0; i < before; i++) await look({});
    const one = paid(known.latest + 1);
    await look({ events: [one] });
    isThere();
    await look({ events: [one] });
    isThere();
  });

  it.each([0, 1])('is there a look later when the node that knows the events was behind (after %s others)', async (before) => {
    for (let i = 0; i < before; i++) await look({});
    const one = paid(known.latest + 3);
    known.latest += 2;
    await look({ events: [one], behind: 2 });
    expect(says()).toEqual([]);
    await look({ events: [one] });
    isThere();
  });

  it('is asked for by the number of the last ledger, and not with the whole of it', async () => {
    await look({ events: [paid(known.latest + 1)] });
    isThere();
    expect(asked).not.toContain('getLatestLedger');
  });

  it('is there too when a node does not say how it is', async () => {
    healthy = false;
    await look({ events: [paid(known.latest + 1)] });
    isThere();
  });
});

describe('money that the events tell of', () => {
  /** The events say that a friend paid this to the wallet's own address, in one transaction. */
  const cameIn = async (...transfers: { coin: string; from?: string; by?: string; units?: bigint }[]) => {
    const [{ ledger, hash, at }] = [swapByContract(people)];
    await look({ events: [{ ledger, hash, at, operations: [], transfers: transfers.map((one) => ({ operation: 0, from: people.friend, to: wallet, units: 10_000_000_000n, ...one })) }] });
    return says();
  };

  it.each([
    ['XLM', XLM, 'Received, +1,000 XLM'],
    ['a coin with an issuer', USDC, 'Received, +1,000.00 USDC'],
  ])('is an entry and is told when the coin’s own contract says so: %s', async (_, coin, row) => {
    expect(await cameIn({ coin })).toEqual([row]);
    expect(told()).toEqual(['received']);
  });

  // Breaks: whoever puts a contract on Stellar can have the phone say that money came in.
  it.each([
    ['another contract, of XLM', { coin: XLM, by: contract() }],
    ['another contract, of USDC', { coin: USDC, by: contract() }],
    ['the contract of another coin', { coin: USDC, by: contractOf(XLM) }],
    ['the contract of a coin with the same name', { coin: USDC, by: contractOf(`USDC:${account()}`) }],
    ['nobody', { coin: USDC, by: '' }],
    ['a contract, of a coin without an issuer', { coin: 'USDC', by: contract() }],
    ['a contract, of a coin with an issuer that is none', { coin: 'USDC:somebody', by: contract() }],
    ['a contract, of no coin', { coin: '', by: contract() }],
  ])('is no entry and is not told when it is the word of %s', async (_, transfer) => {
    expect(await cameIn(transfer)).toEqual([]);
    expect(told()).toEqual([]);
  });

  // Anybody can make a coin and give it any name, so Veil knows a coin by its code and its issuer.
  it.each([
    ['of dollars', 'USDC', 'Unknown token, +1,000'],
    ['of dollars, in other capitals', 'Usdc', 'Unknown token, +1,000'],
    ['of XLM', 'XLM', 'Unknown token, +1,000'],
    ['of another coin that Veil knows', 'AQUA', 'Unknown token, +1,000'],
    ['of its own', 'USDT', 'Unknown token, +1,000 USDT'],
  ])('is an unknown token, and is not told, when an issuer that Veil does not know made the coin and gave it a name %s', async (_, code, row) => {
    expect(await cameIn({ coin: `${code}:${people.issuer}` })).toEqual([row]);
    expect(told()).toEqual([]);
  });

  it.each([
    [USDC, 'Received, +1,000.00 USDC'],
    [`USDC:${account()}`, 'Unknown token, +1,000'],
  ])('goes by the issuer too when it waited to be claimed: %s', async (coin, row) => {
    expect(await cameIn({ coin, from: StrKey.encodeClaimableBalance(Buffer.alloc(33, 7).fill(0, 0, 1)) })).toEqual([row]);
  });

  it('is an entry for each coin, also when Veil knows none of them and the sums are the same', async () => {
    expect(await cameIn({ coin: `USDC:${people.issuer}` }, { coin: `EURC:${people.issuer}` }, { coin: `USDC:${people.other}` })).toEqual(['Unknown token, +1,000', 'Unknown token, +1,000', 'Unknown token, +1,000']);
  });

  it('is told when XLM came, whatever came with it', async () => {
    expect((await cameIn({ coin: `USDC:${people.issuer}` }, { coin: XLM, units: 50_000_000n })).sort()).toEqual(['Received, +5 XLM', 'Unknown token, +1,000']);
    expect(told()).toEqual(['received']);
  });
});

describe('real money and test money', () => {
  it('have their own payments each, also when a look at one of them ends after a look at the other', async () => {
    const cameIn = (ledger: number, transfer: { coin: string; units: bigint; by?: string }) => ({
      horizon: [], latest: ledger + 1, events: [{ ...swapByContract(people, ledger), operations: [], transfers: [{ operation: 0, from: people.friend, to: wallet, ...transfer }] }],
    });
    const [real, test] = [cameIn(66_000_300, { coin: USDC, units: 30_000_000n }), cameIn(4_000_300, { coin: XLM, units: 100_000_000_000n, by: Asset.native().contractId(Networks.TESTNET) })];
    const rows = async () => (await loadHorizonActivityPage(wallet, 25)).records.map(({ amount, asset }) => `${amount} ${asset}`);
    known = real;
    expect(await rows()).toEqual(['3 USDC']);

    // The next look at real money has to wait for the events.
    let answered = () => {};
    const waits = new Promise<void>((done) => (answered = done));
    const isAsked = new Promise<void>((asksForEvents) => {
      stop();
      stop = catchAll(async ({ url, body }) => {
        if (`${body}`.includes('getEvents') && known !== test) {
          asksForEvents();
          await waits;
        }
        return { status: 200, body: JSON.stringify(answer(url, body)) };
      });
    });
    known = { ...real, latest: real.latest + 1 };
    const late = rows();
    await isAsked;
    await setNetwork('testnet');
    known = test;
    expect(await rows()).toEqual(['10,000 XLM']);
    known = { ...real, latest: real.latest + 1 };
    answered();
    expect(await late).toEqual(['3 USDC']);

    await setNetwork('mainnet');
    known = { ...real, latest: real.latest + 2 };
    expect(await rows()).toEqual(['3 USDC']);
  });
});

describe('what a contract does', () => {
  it('is told without a transfer that nobody can make', async () => {
    const one = swapByContract({ ...people, other: contract() });
    const [given, came] = one.transfers;
    await look({ events: [{ ...one, transfers: [given, came, { ...given, from: people.friend, to: people.me, units: -5n }] }] });
    expect(says()).toEqual(['Swapped, +2.0986 USDC, You gave 18 XLM']);
  });

  it('is one row when it made a coin for the person in parts', async () => {
    const made = ['0.6701753', '0.7443343', '0.7663684'].map((amount) => ({ asset_type: 'credit_alphanum4', asset_code: 'KALE', asset_issuer: people.issuer, type: 'mint', to: people.me, amount }));
    const one = contractCall(people.me, []);
    await look({ horizon: [{ ...one, operations: [{ ...one.operations[0], asset_balance_changes: made }] }] });
    expect(says()).toEqual(['Unknown token, +2.1809 KALE']);
  });
});

describe('on pages', () => {
  /**
   * Oldest first. In the third the exchange's fee stands before the swap, as it can where somebody
   * else pays for the transaction. `silent` transactions, of which Activity says nothing, stand before the last one.
   */
  const history = (silent = 0) => {
    const [one, two, three, four] = [swapWithQuarter(people, 66_000_201), swapAndFriend(people, 66_000_202), swapWithQuarter(people, 66_000_203), swapWithTenth(people, 66_000_230)];
    const [swap, fee] = three.operations;
    three.operations = [{ ...fee, id: swap.id, paging_token: swap.id }, { ...swap, id: fee.id, paging_token: fee.id }];
    const nothing = Array.from({ length: silent }, (_, i): Told => {
      const other = swapWithQuarter(people, 66_000_210 + i);
      return { ...other, operations: [{ ...other.operations[0], type: 'change_trust' }], transfers: [] };
    });
    return [one, two, three, ...nothing, four];
  };

  it.each([1, 2, 3, 4])('is never cut, when a page has %s rows', async (limit) => {
    for (let silent = 0; silent < 16; silent++) {
      known = { ...known, horizon: history(silent) };
      const whole = (await loadHorizonActivityPage(wallet, 100)).records;
      expect(whole.map(({ type }) => type)).toEqual(['swapped', 'swapped', 'sent', 'swapped', 'swapped']);

      const rows: TxRecord[] = [];
      let cursor: string | null = null;
      do {
        const page = await loadHorizonActivityPage(wallet, limit, cursor ?? undefined);
        rows.push(...page.records);
        cursor = page.ended ? null : page.nextCursor;
      } while (cursor);
      expect(rows).toEqual(whole);
    }
  });

  it.each([1, 2])('stays whole beside %s newer that only the events know', async (newer) => {
    const [, one] = history();
    const events = Array.from({ length: newer }, (_, i) => swapByContract({ ...people, me: wallet, other: contract() }, 66_000_300 + i));
    known = { ...known, horizon: [one], events, latest: 66_000_310 };
    const { records } = await loadHorizonActivityPage(wallet, 2);
    expect(records.map(({ type }) => type)).toEqual([...events.map(() => 'swapped'), 'sent', 'swapped']);
  });

  it('says of a fee that only the events know what it was for', async () => {
    const one = swapByContract({ ...people, me: wallet, other: people.friend });
    const paid = one.transfers[0]!;
    known = { ...known, events: [{ ...one, transfers: [paid, { ...paid, to: VEIL_FEE_ACCOUNT, units: 36_000n }] }], latest: 66_000_310 };
    expect((await loadHorizonActivityPage(wallet, 25)).records).toMatchObject([{ amount: '18', veilFee: { amount: '0.0036', asset: 'XLM' } }, { amount: '0.0036', feeFor: { to: people.friend } }]);
  });

  it('has all of a transaction that only the events know, although the page ends there', async () => {
    const one = swapByContract({ ...people, me: wallet, other: people.friend });
    const paid = one.transfers[0]!;
    known = { ...known, events: [{ ...one, transfers: [paid, { ...paid, to: VEIL_FEE_ACCOUNT, units: 36_000n }] }], latest: 66_000_310 };
    const amounts = async () => (await loadHorizonActivityPage(wallet, 1)).records.map(({ amount }) => amount);
    expect(await amounts()).toEqual(['18', '0.0036']);
    // It is remembered whole, for when the network has no answer about the events, or none at all.
    for (const unanswered of ['getEvents', '']) {
      stop();
      stop = catchAll(async ({ url, body }) => (`${body}`.includes(unanswered) ? { status: 500, body: '' } : { status: 200, body: JSON.stringify(answer(url, body)) }));
      known.latest++;
      expect(await amounts()).toEqual(['18', '0.0036']);
    }
  });
});
