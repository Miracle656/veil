/**
 * The services against what Stellar's testnet and Veil's server really said
 * (services/testing/http.ts, recorded by scripts/live-testnet.mjs --record). No
 * network is reached. The figures are read off the recordings, so what is checked is
 * that each thing is there and holds together.
 */
let mockAccount: string | null = null;
let mockWallet: string | null = null;
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockAccount }));
jest.mock('../../lib/walletStore', () => ({
  getWalletAddress: async () => mockWallet,
  getSignerSecret: async () => null,
  getPasskeyId: async () => null,
  getPasskeyPublicKey: async () => null,
}));

import { hydrateNetwork } from '../../lib/network';
import { deviceStore } from '../../shared/lib/deviceStore';
import * as agent from '../agent';
import * as crossChain from '../crossChain';
import * as deposits from '../deposits';
import * as perps from '../perps';
import * as pools from '../pools';
import { play } from '../testing/http';
import * as lending from '../yield';

let stop = () => {};
/** Plays `name`, at the time it was recorded and for the account it was recorded with. */
function on(name: string) {
  const played = play(name);
  jest.spyOn(Date, 'now').mockReturnValue(played.at);
  mockAccount = typeof played.about.account === 'string' ? played.about.account : null;
  stop = played.stop;
  return played;
}

beforeAll(() => hydrateNetwork());
beforeEach(() => {
  mockAccount = null;
  mockWallet = null;
  for (const key of deviceStore.keys()) deviceStore.remove(key);
});
afterEach(() => {
  stop();
  jest.restoreAllMocks();
});

describe('perps', () => {
  it('reads each market with its price, its day and what the pool can back', async () => {
    on('perps-markets');
    const markets = await perps.readMarkets();
    expect(markets.map(({ pair }) => pair)).toEqual(['XLM-USD', 'BTC-USD', 'ETH-USD']);
    for (const { market, why, price, change, maxLeverage, room } of markets) {
      expect(why).toBeNull();
      expect(market).not.toBeNull();
      expect(Number(price)).toBeGreaterThan(0);
      expect(typeof change).toBe('number');
      expect(maxLeverage).toBe(10);
      expect(room).toBeGreaterThan(0n);
    }
  });

  it('reads the person’s USDC and open position, and quotes another', async () => {
    const { about } = on('perps-trader');
    const trader = (await perps.readTrader())!;
    expect(trader).toMatchObject({ network: 'testnet', account: about.account, usdc: 80_000_000n, unread: [], waiting: null });
    expect(trader.positions).toHaveLength(1);
    const [held] = trader.positions;
    expect(held).toMatchObject({ side: 'long', leverage: 2 });
    expect(held.quote!.equity).toBeGreaterThan(0n);

    stop();
    on('perps-markets');
    const [market] = await perps.readMarkets();
    const ask = (over: object) => perps.quoteOpen({ market, trader, side: 'long', margin: '2', leverage: 5, ...over });
    const good = ask({});
    if (!good.ok) throw new Error(good.why);
    expect(good.quote).toMatchObject({ network: 'testnet', account: about.account, margin: 20_000_000n, leverage: 5 });
    expect(good.quote.preview.size).toBe(100_000_000n);
    expect(good.quote.preview.liquidationPrice).toBeLessThan(market.market!.price!);
    expect(ask({ margin: '' })).toMatchObject({ ok: false, why: expect.stringContaining('how much USDC') });
    expect(ask({ margin: '9' })).toMatchObject({ ok: false, why: expect.stringContaining('has 8.00 USDC') });
    expect(ask({ leverage: 11 })).toMatchObject({ ok: false, why: expect.stringContaining('from 1x to 10x') });
    expect(ask({ market: { ...market, market: { ...market.market!, price: null } } })).toMatchObject({ ok: false, why: expect.stringContaining('no agreed price') });
    // One that is not confirmed holds up the next.
    expect(ask({ trader: { ...trader, waiting: { hash: 'a', until: null, what: 'x' } } })).toEqual({ ok: false, why: perps.WAITING });
  });
});

describe('pools', () => {
  it('lists pools of tokens Veil knows, largest first, and quotes both amounts', async () => {
    on('pools');
    const now = await pools.readPools();
    expect(now.unread).toBe(0);
    expect(now.pools.map(({ name }) => name)).toContain('XLM and USDC');
    const sizes = now.pools.map(({ sizeUsd }) => sizeUsd ?? -1);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    const pool = now.pools.find(({ name }) => name === 'XLM and USDC')!;
    expect(pool).toMatchObject({ fee: 0.003, mine: null, closed: null });
    const quote = pools.quotePutIn({ now: pool, pools: now, side: 'a', typed: '2' });
    if (!quote.ok) throw new Error(quote.why);
    expect(quote.quote.most.a).toBe(20_000_000n);
    expect(quote.quote.outcome.shares).toBeGreaterThan(0n);
    // The first time: a line for the pool's shares locks 1 XLM.
    expect(quote.quote.xlm.locks).toBe(10_000_000n);
    expect(pools.quotePutIn({ now: pool, pools: now, side: 'a', typed: '999999' })).toMatchObject({ ok: false, why: expect.stringContaining('Not enough XLM') });
    expect(pools.quoteTakeOut({ now: pool, pools: now, percent: '50' })).toEqual({ ok: false, why: 'You have nothing in this pool.' });
  });

  it('shows what the person has in one, and what a part of it gives back', async () => {
    on('pools-in');
    const now = await pools.readPools();
    const mine = now.pools.find((pool) => pool.mine)!;
    expect(mine.mine!.part).toBeGreaterThan(0);
    const half = pools.quoteTakeOut({ now: mine, pools: now, percent: '50' });
    const all = pools.quoteTakeOut({ now: mine, pools: now, percent: '100' });
    if (!half.ok || !all.ok) throw new Error('not quoted');
    expect(all.quote.shares).toBe('all');
    expect(all.quote.back).toEqual(mine.mine!.amounts);
    expect(half.quote.back.a * 2n).toBeLessThanOrEqual(all.quote.back.a);
  });
});

describe('yield', () => {
  it('reads the three places with their rates and what is free', async () => {
    on('yield');
    const now = await lending.readYield();
    expect(now).toMatchObject({ network: 'testnet', coin: 'USDC (Blend test)', half: null });
    expect(now.places.map(({ place }) => place.kind).sort()).toEqual(['pool', 'pool', 'vault']);
    for (const { rate, venue, held, closed } of now.places) {
      expect(rate).not.toBeNull();
      expect(venue.figures!.size).toBeGreaterThan(0n);
      expect(held).toBe(0n);
      expect(closed).toBeNull();
    }
    expect(lending.quotePutIn({ now: now.places[0], all: now, typed: '5' })).toEqual({ ok: false, why: 'Your spending account holds 0 USDC (Blend test).' });
  });

  it('shows what is lent, and quotes a year of it', async () => {
    on('yield-in');
    const now = await lending.readYield();
    const lent = now.places.filter(({ held }) => (held ?? 0n) > 0n);
    expect(lent).toHaveLength(1);
    const [best] = now.places;
    const quote = lending.quotePutIn({ now: best, all: now, typed: '0.5' });
    if (!quote.ok) throw new Error(quote.why);
    expect(quote.quote.year).toBe((5_000_000n * BigInt(Math.round(best.rate! * 1e9))) / 1_000_000_000n);
  });

  it('says how Veil knows: each label with what was read and how to read it again', async () => {
    on('yield');
    const { places } = await lending.readYield();
    stop();
    for (const { place } of places) {
      on(`yield-labels-${place.kind}-${place.id.slice(0, 6)}`);
      const labels = (await lending.readHowVeilKnows(place))!;
      stop();
      expect(labels.length).toBeGreaterThan(5);
      for (const { title, text, reads, unread } of labels) {
        expect(unread).toBe(false);
        expect(title && text).toBeTruthy();
        for (const { command, returned } of reads) expect(command && returned).toBeTruthy();
      }
    }
    expect(await lending.readHowVeilKnows({ kind: 'pool', id: 'somewhere' }).catch(() => null)).toBeNull();
  });
});

describe('deposit addresses', () => {
  it('finds what came in to an M address, and keeps it', async () => {
    const { about } = on('deposits');
    const back = await deposits.readListFile(about.list as string);
    expect(back).toMatchObject({ ok: true, added: 1 });
    expect((await deposits.keptDeposits())!.addresses[0].cameIn.state).toBe('waiting');
    const now = (await deposits.readDepositsNow())!;
    expect(now).toMatchObject({ look: 'all', kept: true, unknown: [] });
    const [{ address, link, cameIn }] = now.addresses;
    expect(address).toMatchObject({ kind: 'account', on: about.account, name: 'Ada', asset: 'XLM', amount: 30_000_000n });
    expect(link).toMatch(/^https:\/\/app\.useveilapp\.xyz\/pay\/M[A-Z2-7]{68}\?n=testnet&asset=XLM&amount=3/);
    // The owner's own name for it is not in the link.
    expect(link).not.toContain('Ada');
    expect(cameIn).toMatchObject({ state: 'paid', totals: { XLM: 30_000_000n } });
    // And it is there again without the network.
    stop();
    expect((await deposits.keptDeposits())!.addresses[0].cameIn.state).toBe('paid');
  });

  it('reads an address, a link, and says no to one for the other network', async () => {
    const { about } = play('deposits');
    stop();
    mockAccount = about.account as string;
    await deposits.readListFile(about.list as string);
    const { address, link } = (await deposits.keptDeposits())!.addresses[0];
    expect(await deposits.readPayable(address.address)).toMatchObject({ ok: true, kind: 'account', behind: about.account, request: { amount: null } });
    expect(await deposits.readPayable(`Pay me here: ${link}`)).toMatchObject({ ok: true, request: { asset: 'XLM', amount: 30_000_000n } });
    expect(await deposits.readPayable(link.replace('n=testnet', 'n=mainnet'))).toMatchObject({ ok: false });
    expect(await deposits.readPayable(address.address.replace(/.$/, '2'))).toMatchObject({ ok: false });
    expect(await deposits.readPayable(about.account as string)).toBeNull();
  });
});

describe('agent limits', () => {
  it('reads the limit, what is left of it and the list, from the contracts', async () => {
    const { about } = on('agent-limits');
    expect(await agent.readLimits(about.wallet as string, about.rule as number)).toEqual({ limitXlm: 2, spentXlm: 1, leftXlm: 1, recipients: [about.cafe] });
  });
});

describe('dollars from another chain', () => {
  it('gives the chains with their fees, and where the money lands', async () => {
    const { about } = on('cross-chain-routes');
    const { routes, why, lands, unfinished } = await crossChain.readRoutes();
    expect(why).toBeNull();
    expect(routes.map(({ chain }) => chain.name)).toContain('Base Sepolia');
    expect(lands).toEqual({ address: about.account, kind: 'spending' });
    expect(unfinished).toEqual([]);
  });

  it('says that a transfer has arrived, and whose it was', async () => {
    on('cross-chain-arrived');
    const said: string[] = [];
    const how = await crossChain.bringIn({ domain: 6, hash: '0x7349296eb332d0f83d78ddf58978609ec8659690c9e495d13263290be402fe27' }, ({ is }) => said.push(is));
    expect(how).toMatchObject({ is: 'arrived', now: false, usdc: '15.000001', mine: false, link: null });
    expect(said).toEqual(['asking', 'arrived']);
  });

  it('tells no answer from a no', async () => {
    const real = globalThis.fetch;
    stop = () => void (globalThis.fetch = real);
    const hash = `0x${'1'.repeat(64)}`;
    const bring = async (answering: () => Promise<unknown>) => {
      globalThis.fetch = answering as never;
      return crossChain.bringIn({ domain: 6, hash }, () => {});
    };
    const answered = (status: number, body: object) => async () => ({ ok: status < 300, status, url: '', json: async () => body });
    expect(await bring(async () => { throw new TypeError('Network request failed'); })).toMatchObject({ is: 'unknown' });
    expect(await bring(answered(503, { error: 'Veil is busy.' }))).toEqual({ is: 'unknown', message: 'Veil is busy.' });
    expect(await bring(answered(422, { error: 'This transfer is not for Stellar.' }))).toEqual({ is: 'refused', message: 'This transfer is not for Stellar.', again: null });
    expect(await crossChain.bringIn({ domain: 6, hash: 'abc' }, () => {})).toMatchObject({ is: 'refused' });
  });
});
