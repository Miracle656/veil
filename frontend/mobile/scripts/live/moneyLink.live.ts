/** Money links on Stellar's testnet, with keys made here. Run: node scripts/live-testnet.mjs "money link" */
import { Asset, Claimant, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
jest.mock('../../lib/passkey', () => ({ requirePasskey: jest.fn(async () => undefined), assertWithPrf: jest.fn() }));

import { inLink, resolveDeepLink } from '../../lib/deepLinks';
import { getNetworkName, hydrateNetwork } from '../../lib/network';
import { fillWithTestMoney } from '../../services/money';
import * as links from '../../services/moneyLink';
import * as swapping from '../../services/swap';
import { lookAtLink, takeLink, takeOldBack, type LinkRef } from '../../services/takeLink';
import { USDC_TESTNET_ISSUER } from '../../shared/lib/assets';
import { deviceStore } from '../../shared/lib/deviceStore';

const [me, other] = [Keypair.random(), Keypair.random()];
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');
const nothing = () => {};
const said = (what: string, value: unknown) => process.stdout.write(`\n${what}: ${JSON.stringify(value, (_, one) => (typeof one === 'bigint' ? one.toString() : one))}\n`);
const as = (key: Keypair) => void mockSecure.set('veil_signer_secret', key.secret());
const ticket = (key: Keypair) => ({ network: 'testnet' as const, account: key.publicKey() });
/** As the app has it when the link is opened. */
const refOf = (url: string): LinkRef => ({ network: 'testnet', secret: inLink(new URLSearchParams(resolveDeepLink(url).split('?')[1]).get('k')!)!.secret });
const holds = async (key: Keypair) => (await horizon.loadAccount(key.publicKey())).balances.map((line) => `${line.balance} ${'asset_code' in line ? line.asset_code : 'XLM'}`);

async function make(more: Partial<links.LinkOrder>) {
  as(me);
  const ended = await links.makeLink({ ...ticket(me), coin: 'XLM', amount: 10_000_000n, note: '', forNew: true, ...more }, nothing);
  said('made', { is: ended.is, hash: 'hash' in ended ? ended.hash : ended });
  if (ended.is !== 'sent') throw new Error('not made');
  return ended.value;
}
async function take(ref: LinkRef, by: Keypair) {
  as(by);
  const ended = await takeLink(ref, ticket(by), nothing);
  said('taken', ended);
  return ended;
}

beforeAll(async () => {
  await hydrateNetwork();
  expect(getNetworkName()).toBe('testnet');
  as(me);
  expect(await fillWithTestMoney(me.publicKey())).toBe(true);
  expect(await fillWithTestMoney(other.publicKey())).toBe(true);
  const [xlm, usdc] = swapping.swapCoins('testnet');
  expect(await swapping.swap(await swapping.readPrice({ account: me.publicKey(), from: xlm, to: usdc, pays: 200_000_000n }), nothing)).toMatchObject({ is: 'sent' });
});

it('money link: a new person takes USDC, and the next one is told', async () => {
  const made = await make({ coin: 'USDC', note: 'For the taxi' });
  // As on another phone, which knows nothing of it.
  for (const key of deviceStore.keys()) deviceStore.remove(key);
  const row = (await links.readLinks())!.links[0];
  expect(row).toMatchObject({ address: made.address, coin: 'USDC', amount: 10_000_000n, start: 35_000_000n, is: 'open' });
  expect(await links.showLink(ticket(me), { ...row, note: 'For the taxi' }, nothing)).toMatchObject({ is: 'sent', value: { url: made.url } });

  const fresh = Keypair.random();
  expect(await lookAtLink(refOf(made.url), null)).toMatchObject({ is: 'ready', forNew: true });
  expect(await take(refOf(made.url), fresh)).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_000_000n } });
  said('the new person has', await holds(fresh));
  expect(await lookAtLink(refOf(made.url), fresh.publicKey())).toMatchObject({ is: 'mine' });
  expect(await take(refOf(made.url), other)).toMatchObject({ is: 'refused' });
  as(me);
  expect(await links.takeBack(ticket(me), row, nothing)).toEqual({ is: 'refused', message: links.TAKEN_FIRST });
});

it('money link: XLM comes back with the spending key alone', async () => {
  await make({ amount: 20_000_000n });
  const row = (await links.readLinks())!.links.find(({ is }) => is === 'open')!;
  const ended = await links.takeBack(ticket(me), row, nothing);
  said('back', ended);
  expect(ended).toMatchObject({ is: 'sent', value: { coin: 'XLM', amount: 35_000_000n } });
  expect((await links.readLinks())!.links.find(({ address }) => address === row.address)).toMatchObject({ is: 'back' });
});

it('money link: without the XLM for a new account, somebody with an account takes it and the sender’s reserve comes back', async () => {
  const made = await make({ coin: 'USDC', forNew: false });
  expect((await horizon.loadAccount(me.publicKey())).num_sponsoring).toBe(4);
  expect(await lookAtLink(refOf(made.url), null)).toMatchObject({ is: 'ready', forNew: false });
  expect(await take(refOf(made.url), other)).toMatchObject({ is: 'sent' });
  expect((await horizon.loadAccount(me.publicKey())).num_sponsoring).toBe(0);
});

/** One of the older kind, as version 35 of the app made them. */
async function old(seconds = 3_600) {
  const link = Keypair.random();
  const until = String(Math.floor(Date.now() / 1000) + seconds);
  const tx = new TransactionBuilder(await horizon.loadAccount(me.publicKey()), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.createClaimableBalance({ asset: new Asset('USDC', USDC_TESTNET_ISSUER), amount: '1', claimants: [new Claimant(link.publicKey(), Claimant.predicateUnconditional()), new Claimant(me.publicKey(), Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(until)))] }))
    .setTimeout(60).build();
  tx.sign(me);
  await horizon.submitTransaction(tx);
  const { records } = await horizon.claimableBalances().claimant(link.publicKey()).call();
  return { network: 'testnet' as const, secret: link.secret(), balanceId: records[0].id };
}

it('money link: a stranger pays a little into it, and all of it goes to whoever takes it', async () => {
  const usdc = new Asset('USDC', USDC_TESTNET_ISSUER);
  const made = await make({ coin: 'USDC' });
  const pay = async (from: Keypair, asset: Asset) => {
    const tx = new TransactionBuilder(await horizon.loadAccount(from.publicKey()), { fee: '1000', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: made.address, asset, amount: '0.0001' })).setTimeout(60).build();
    tx.sign(from);
    await horizon.submitTransaction(tx);
  };
  await pay(other, Asset.native());
  await pay(me, usdc);
  const fresh = Keypair.random();
  expect(await lookAtLink(refOf(made.url), null)).toMatchObject({ is: 'ready', forNew: true, amount: 10_001_000n, beside: 35_001_000n });
  expect(await take(refOf(made.url), fresh)).toMatchObject({ is: 'sent', value: { coin: 'USDC', amount: 10_001_000n, xlm: 35_001_000n } });
  said('the new person has', await holds(fresh));
});

it('money link: an older one is made ready for a new person, or lent to by somebody with an account', async () => {
  as(me);
  const one = await old();
  expect(await lookAtLink(one, null)).toMatchObject({ is: 'ready', forNew: false, lend: 22_000_000n });
  expect((await links.readLinks())!.old).toMatchObject([{ id: one.balanceId, is: 'waiting' }]);
  expect(await links.getReady(ticket(me), { id: one.balanceId }, nothing)).toMatchObject({ is: 'sent' });
  const fresh = Keypair.random();
  expect(await take(one, fresh)).toMatchObject({ is: 'sent' });
  said('the new person has', await holds(fresh));
  as(me);
  const two = await old();
  expect(await take(two, other)).toMatchObject({ is: 'sent' });
  expect(await lookAtLink(two, other.publicKey())).toMatchObject({ is: 'mine' });
});

it('money link: an older one comes back to its sender with the XLM that got it ready', async () => {
  as(me);
  const whole = { is: 'sent', value: { coin: 'USDC', amount: 10_000_000n, xlm: 35_000_000n } };
  // By opening the link, before its time is over.
  const early = await old();
  expect(await links.getReady(ticket(me), { id: early.balanceId }, nothing)).toMatchObject({ is: 'sent' });
  expect(await lookAtLink(early, me.publicKey())).toMatchObject({ is: 'ready', own: true, beside: 35_000_000n });
  expect(await take(early, me)).toMatchObject(whole);

  const [opened, listed, kept] = [await old(1), await old(1), await old(1)];
  for (const { balanceId } of [opened, listed, kept]) expect(await links.getReady(ticket(me), { id: balanceId }, nothing)).toMatchObject({ is: 'sent' });
  // By opening it once its time is over, when it is over for everybody else.
  expect(await lookAtLink(opened, other.publicKey())).toEqual({ is: 'time-over' });
  expect(await take(opened, me)).toMatchObject(whole);
  // From the list the XLM stays in the link, and the link still brings it.
  const row = async (id: string) => (await links.readLinks())!.old.find((one) => one.id === id)!;
  expect(await row(listed.balanceId)).toMatchObject({ is: 'over', xlm: 35_000_000n, unshared: false });
  expect(await takeOldBack(ticket(me), await row(listed.balanceId), nothing)).toMatchObject({ is: 'sent', value: { amount: 10_000_000n, xlm: 0n, left: 35_000_000n } });
  expect(await take(listed, me)).toMatchObject({ is: 'sent', value: { coin: 'XLM', amount: 35_000_000n } });
  // One that this phone still has comes back whole from the list.
  mockSecure.set('veil_money_link_sent', JSON.stringify({ made: { balanceId: kept.balanceId, claimUrl: `https://app.useveilapp.xyz/claim/${kept.balanceId}?network=testnet#s=${kept.secret}` } }));
  expect(await row(kept.balanceId)).toMatchObject({ unshared: true });
  expect(await takeOldBack(ticket(me), await row(kept.balanceId), nothing)).toMatchObject(whole);
  expect((await links.readLinks())!.old).toEqual([]);
  said('the sender has', await holds(me));
});
