/** Run by scripts/live-testnet.mjs. Testnet only, with keys made here. */
import { createHash, randomBytes } from 'crypto';

import { p256 } from '@noble/curves/nist';
import { Keypair } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
/** A passkey made of software, as the phone's would answer. */
const mockPasskey = { secret: new Uint8Array(0), prompts: 0 };
jest.mock('../../lib/passkey', () => ({
  requirePasskey: jest.fn(async () => void (mockPasskey.prompts += 1)),
  assertWithPrf: jest.fn(async (id: string, challenge: Uint8Array, salts: { first: Uint8Array; second?: Uint8Array }) => {
    mockPasskey.prompts += 1;
    return mockAssertion(id, challenge, salts);
  }),
}));

import { hydrateNetwork, getNetworkName } from '../../lib/network';
import * as agent from '../../services/agent';
import * as crossChain from '../../services/crossChain';
import * as deposits from '../../services/deposits';
import * as perps from '../../services/perps';
import { deviceStore } from '../../shared/lib/deviceStore';
import * as pools from '../../services/pools';
import { record } from '../../services/testing/http';
import * as lending from '../../services/yield';
import { fillWithTestMoney, readMoney } from '../../services/money';

const sha = (bytes: Uint8Array) => new Uint8Array(createHash('sha256').update(bytes).digest());
const url64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

function mockAssertion(_id: string, challenge: Uint8Array, salts: { first: Uint8Array; second?: Uint8Array }) {
  const authenticatorData = new Uint8Array([...sha(new TextEncoder().encode('app.useveilapp.xyz')), 0x05, 0, 0, 0, 1]);
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: url64(challenge), origin: 'https://app.useveilapp.xyz', crossOrigin: false }));
  const signed = sha(new Uint8Array([...authenticatorData, ...sha(clientDataJSON)]));
  const prf = (salt: Uint8Array) => sha(new Uint8Array([...mockPasskey.secret, ...salt]));
  return {
    authenticatorData,
    clientDataJSON,
    signature: p256.sign(signed, mockPasskey.secret, { lowS: true, prehash: false }).toCompactRawBytes(),
    prfFirst: prf(salts.first),
    prfSecond: salts.second ? prf(salts.second) : null,
  };
}

const said = (what: string, value: unknown) =>
  process.stdout.write(`\n${what}\n${JSON.stringify(value, (_, one) => (typeof one === 'bigint' ? one.toString() : one), 1)}\n`);
const steps: string[] = [];
const told = (doing: { is: string }) => void steps.push(doing.is);

const be = (key: Keypair) => void mockSecure.set('veil_signer_secret', key.secret());

/** Runs `work`, and keeps the network's answers under `name` when they are recorded. */
async function kept<T>(name: string, work: () => Promise<T>, about: Record<string, unknown> = { account: me.publicKey() }): Promise<T> {
  const tape = record();
  try {
    const value = await work();
    if (process.env.VEIL_RECORD) tape.save(name, about);
    return value;
  } finally {
    tape.stop();
  }
}

const me = Keypair.random();

beforeAll(async () => {
  await hydrateNetwork();
  expect(getNetworkName()).toBe('testnet');
  be(me);
  expect(await fillWithTestMoney(me.publicKey())).toBe(true);
});
beforeEach(() => void (steps.length = 0));

it('perps: markets, the guard, the chart, then a position opened and closed', async () => {
  const markets = await kept('perps-markets', () => perps.readMarkets());
  said('Markets', markets.map(({ pair, price, change, maxLeverage, room, why }) => ({ pair, price, change, maxLeverage, room: room && perps.formatUsdc(room), why })));
  expect(markets.map(({ why }) => why)).toEqual([null, null, null]);
  const [xlm, btc] = markets;
  const guard = await perps.readGuard(btc.info);
  said('Guard on BTC', guard);
  expect(guard.readings.length).toBe(3);
  expect((await perps.readChart(btc.info, 60 * 60_000)).length).toBeGreaterThan(2);
  said('Trades of the last day', (await perps.readTrades(btc.info)).length);

  let trader = (await perps.readTrader())!;
  expect(trader.usdc).toBeNull();
  expect(await perps.getUsdcForPerps(trader, told)).toMatchObject({ is: 'sent' });
  trader = (await perps.readTrader())!;
  expect(trader.usdc).toBe(100_000_000n);
  const market = xlm.price ? xlm : btc;
  if (!market.price) return said('No agreed price now', 'nothing was traded');
  const quote = perps.quoteOpen({ market, trader, side: 'long', margin: '2', leverage: 2 });
  if (!quote.ok) return said('Not opened', quote.why);
  const opened = await perps.openPosition(quote.quote, told);
  said('Opened', opened);
  expect(opened.is).toBe('sent');
  const holding = await kept('perps-trader', () => perps.readTrader());
  said('Position', holding);
  expect(holding!.positions).toHaveLength(1);
  const closedNow = await perps.closePosition(holding!.positions[0], holding!, told);
  said('Closed', closedNow);
  expect(closedNow.is).toBe('sent');
  expect(steps).toEqual(expect.arrayContaining(['checking', 'passkey', 'sending', 'sent']));
});

it('pools: what is there, some put in, and all of it out', async () => {
  let now = await kept('pools', () => pools.readPools());
  said('Pools', now.pools.map(({ name, sizeUsd, price, fee, closed }) => ({ name, sizeUsd, price, fee, closed })));
  // A pool of XLM and a token this account can be given: Circle's test USDC, bought for perps.
  const pool = now.pools.find(({ name }) => name === 'XLM and USDC');
  if (!pool || !now.has) return said('No pool to try', now.pools.length);
  const quote = pools.quotePutIn({ now: pool, pools: now, side: 'a', typed: '5' });
  if (!quote.ok) return said('Not put in', quote.why);
  const put = await pools.putIn(quote.quote, told);
  said('Put in', put);
  expect(put.is).toBe('sent');
  now = await kept('pools-in', () => pools.readPools());
  const mine = now.pools.find(({ id }) => id === pool.id)!;
  expect(mine.mine!.shares).toBeGreaterThan(0n);
  const back = pools.quoteTakeOut({ now: mine, pools: now, percent: '100' });
  if (!back.ok) throw new Error(back.why);
  const out = await pools.takeOut(back.quote, told);
  said('Taken out', out);
  expect(out.is).toBe('sent');
});

it('yield: the three places, how Veil knows, some put in, and out', async () => {
  let now = await kept('yield', () => lending.readYield());
  said('Places', now.places.map(({ name, rate, held, closed, back }) => ({ name, rate, held, closed, back })));
  expect(now.places).toHaveLength(3);
  for (const { place, name } of now.places) {
    const labels = await kept(`yield-labels-${place.kind}-${place.id.slice(0, 6)}`, () => lending.readHowVeilKnows(place));
    said(`How Veil knows: ${name}`, labels!.map(({ title, unread, reads }) => `${title}${unread ? ' (unread)' : ''}, from ${reads.length}`));
    expect(labels!.length).toBeGreaterThan(3);
  }
  const quoted = await lending.quoteTestMoney(500_000_000n);
  said('Test money for 50 XLM', quoted);
  const got = await lending.getTestMoney(now as { network: 'testnet'; account: string }, { xlm: 500_000_000n, least: quoted && quoted.least }, told);
  said('Got test money', got);
  expect(got.is).toBe('sent');
  now = await lending.readYield();
  const open = now.places.find(({ closed, place }) => !closed && place.kind === 'pool')!;
  const quote = lending.quotePutIn({ now: open, all: now, typed: '1' });
  if (!quote.ok) throw new Error(quote.why);
  const put = await lending.putIn(quote.quote, told);
  said('Lent', put);
  expect(put.is).toBe('sent');
  const other = now.places.find(({ closed, place }) => !closed && place.id !== open.place.id);
  if (other) {
    const moved = await lending.move(quote.quote, open.place, other.place, told);
    said('Moved', moved);
  }
  now = await kept('yield-in', () => lending.readYield());
  for (const one of now.places.filter(({ held }) => (held ?? 0n) > 0n)) {
    const out = await lending.takeOut(quote.quote, one.place, told);
    said(`Out of ${one.name}`, out);
    expect(out.is).toBe('sent');
  }
});

it('deposits: a new M address, paid by somebody else, and what came in', async () => {
  const made = await deposits.makeAddress({ name: 'Ada', asset: 'XLM', amount: '3', note: 'Invoice 7' });
  said('Made', made);
  if (!made.ok) throw new Error(made.why);
  expect(made.made.address).toMatch(/^M/);

  const payer = Keypair.random();
  be(payer);
  expect(await fillWithTestMoney(payer.publicKey())).toBe(true);
  const read = await deposits.readPayable(made.link);
  if (!read?.ok) throw new Error('not read');
  expect(read).toMatchObject({ kind: 'account', behind: me.publicKey() });
  const quote = await deposits.quotePay({ request: read.request, asset: { code: 'XLM', issuer: null }, typed: '3' });
  if (!quote.ok) throw new Error(quote.why);
  const paid = await deposits.pay(quote.quote, told);
  said('Paid', paid);
  expect(paid.is).toBe('sent');

  be(me);
  let now = await deposits.keptDeposits();
  for (let looks = 0; looks < 10 && now!.addresses[0].cameIn.state !== 'paid'; looks++) {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    now = await deposits.readDepositsNow();
  }
  // Once more from the beginning, for the tests: this phone as if it had only the list.
  const file = await deposits.listFile();
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  await deposits.readListFile(file.text);
  now = await kept('deposits', () => deposits.readDepositsNow(), { account: me.publicKey(), list: file.text });
  said('Came in', now!.addresses.map(({ address, cameIn }) => ({ name: address.name, state: cameIn.state, totals: cameIn.totals })));
  expect(now!.addresses[0].cameIn.state).toBe('paid');
});

it('agent: a wallet with limits, a payment, a refusal, a purchase, the assistant', async () => {
  mockPasskey.secret = new Uint8Array(randomBytes(32));
  mockSecure.set('invisible_wallet_key_id', url64(randomBytes(16)));
  mockSecure.set('invisible_wallet_public_key', Buffer.from(p256.getPublicKey(mockPasskey.secret, false)).toString('hex'));
  expect(await agent.agentClosed()).toBeNull();
  const started = await agent.startVisit(told);
  if (started.is !== 'sent') throw new Error(JSON.stringify(started));
  said('Wallet', { wallet: started.value.wallet, veilPays: started.value.veilPays, prompts: mockPasskey.prompts });
  const [cafe, bookshop] = started.value.shops;
  const given = await agent.giveKey(started.value, { limit: '2', recipients: [cafe.address] }, told);
  if (given.is !== 'sent') throw new Error(JSON.stringify(given));
  const visit = given.value;
  const rule = visit.session.allowance!.ruleId;
  expect(await agent.agentPay(visit, cafe.address, told)).toMatchObject({ is: 'sent' });
  expect(await agent.agentPay(visit, bookshop.address, told)).toMatchObject({ is: 'wallet-refused', refusal: 'not-listed' });
  const limits = await kept('agent-limits', () => agent.readLimits(visit.wallet, rule), { wallet: visit.wallet, rule, cafe: cafe.address });
  said('Limits', { wallet: visit.wallet, rule, ...limits });
  expect(limits).toMatchObject({ limitXlm: 2, spentXlm: 1, leftXlm: 1, recipients: [cafe.address] });
  if (visit.veilPays) {
    const bought = await agent.agentBuy(visit, cafe, told);
    said('Bought', bought);
    expect(bought.is).toBe('sent');
    expect(await agent.agentPay(visit, cafe.address, told)).toMatchObject({ is: 'wallet-refused', refusal: 'over-limit' });
  }
  const higher = await agent.changeLimit(visit, '3', told);
  if (higher.is !== 'sent') throw new Error(JSON.stringify(higher));
  const changed = await agent.readLimits(visit.wallet, rule);
  said('Another limit', { hash: higher.hash, ...changed });
  expect(changed).toMatchObject({ limitXlm: 3, spentXlm: visit.veilPays ? 2 : 1 });
  expect(await agent.agentPay(visit, bookshop.address, told)).toMatchObject({ is: 'wallet-refused', refusal: 'not-listed' });
  expect(await agent.agentPay(visit, cafe.address, told)).toMatchObject({ is: 'sent' });
  said('Assistant ready', await agent.assistantIsReady());
  said('Visit', await agent.readVisit(visit));
  expect((await agent.takeKey(visit, told)).is).toBe('sent');
  mockSecure.delete('invisible_wallet_key_id');
  mockSecure.delete('invisible_wallet_public_key');
});

it('cross-chain: the routes, and a transfer that has arrived', async () => {
  const routes = await kept('cross-chain-routes', () => crossChain.readRoutes());
  said('Routes', { chains: routes.routes.map(({ chain, fastFeeBps }) => `${chain.name} ${fastFeeBps}`), lands: routes.lands, why: routes.why });
  expect(routes.routes.length).toBeGreaterThan(0);
  const how = await kept('cross-chain-arrived', () =>
    crossChain.bringIn({ domain: 6, hash: '0x7349296eb332d0f83d78ddf58978609ec8659690c9e495d13263290be402fe27' }, (one) => told(one)),
  );
  said('Brought in', how);
  expect(how.is).toBe('arrived');
});

it('money: what there is to use', async () => {
  const money = await readMoney();
  said('Money', money);
  expect(money!.spending.there).toBe(true);
});

