/** What a perps ticket shows before and after a trade, from what testnet really said. */
let mockAccount: string | null = null;
jest.mock('../../lib/activity', () => ({ getFeePayerAddress: async () => mockAccount }));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => null, getSignerSecret: async () => null, getPasskeyId: async () => null, getPasskeyPublicKey: async () => null }));

import { hydrateNetwork } from '../../lib/network';
import * as perps from '../perps';
import { play } from '../testing/http';

let stop = () => {};
const on = (name: string) => {
  stop();
  const played = play(name);
  jest.spyOn(Date, 'now').mockReturnValue(played.at);
  mockAccount = typeof played.about.account === 'string' ? played.about.account : null;
  stop = played.stop;
};
beforeAll(() => hydrateNetwork());
afterEach(() => {
  stop();
  jest.restoreAllMocks();
});

it('offers the steps a market allows', () => {
  expect(perps.stepsOf(10)).toEqual([1, 2, 3, 5, 10]);
  expect(perps.stepsOf(4)).toEqual([1, 2, 3, 4]);
  expect(perps.stepsOf(1)).toEqual([1]);
});

it('shows what a trade would do even while it cannot be opened, but never without a price', async () => {
  on('perps-markets');
  const [market] = await perps.readMarkets();
  const look = perps.previewOf({ market, side: 'long', margin: 50_000_000n, leverage: 5 })!;
  expect(look.size).toBe(250_000_000n);
  expect(look.liquidationPrice).toBeLessThan(market.market!.price!);
  expect(perps.previewOf({ market, side: 'short', margin: 50_000_000n, leverage: 5 })!.liquidationPrice).toBeGreaterThan(market.market!.price!);
  expect(perps.previewOf({ market: { ...market, market: null }, side: 'long', margin: 50_000_000n, leverage: 5 })).toBeNull();
  expect(perps.previewOf({ market: { ...market, market: { ...market.market!, price: null } }, side: 'long', margin: 50_000_000n, leverage: 5 })).toBeNull();
});

it('adds up: what was put in, the gain and the fees make what comes back', async () => {
  on('perps-trader');
  const { positions } = (await perps.readTrader())!;
  const sums = perps.sumsOf(positions[0])!;
  expect(sums.putIn).toBe(20_000_000n);
  expect(sums.fees).toBeGreaterThan(0n);
  expect(sums.putIn + sums.result - sums.fees).toBe(sums.back);
  expect(perps.sumsOf({ ...positions[0], quote: null })).toBeNull();
});
