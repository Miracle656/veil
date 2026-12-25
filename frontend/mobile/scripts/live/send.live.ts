/** Send and Swap on Stellar's testnet, with keys made here. Run: node scripts/live-testnet.mjs send */
import { Account, Horizon, Keypair, MuxedAccount, StrKey } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
jest.mock('../../lib/passkey', () => ({ requirePasskey: jest.fn(async () => undefined), assertWithPrf: jest.fn() }));

import { getNetworkName, hydrateNetwork } from '../../lib/network';
import { fillWithTestMoney } from '../../services/money';
import * as sending from '../../services/send';
import * as swapping from '../../services/swap';

const me = Keypair.random();
const other = Keypair.random();
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org');
const nothing = jest.fn();
const said = (what: string, value: unknown) => process.stdout.write(`\n${what}: ${JSON.stringify(value, (_, one) => (typeof one === 'bigint' ? one.toString() : one))}\n`);

beforeAll(async () => {
  await hydrateNetwork();
  expect(getNetworkName()).toBe('testnet');
  mockSecure.set('veil_signer_secret', me.secret());
  expect(await fillWithTestMoney(me.publicKey())).toBe(true);
  expect(await fillWithTestMoney(other.publicKey())).toBe(true);
});

/** Reads `text`, checks and pays, as the screen does. */
async function pays(text: string, typed: string, memo: sending.Memo | null = null) {
  const now = (await sending.readSend())!;
  const read = await sending.readTo(text);
  if (read.is !== 'ready') throw new Error(JSON.stringify(read));
  const quoted = await sending.quoteSend({ now, coin: now.coins[0], typed: read.asked.amount ?? typed, to: read.to, memo: read.asked.memo ?? memo });
  if (!quoted.ok) return quoted;
  const ended = await sending.send(quoted.quote, jest.fn() as never, nothing);
  said(text.slice(0, 40), ended);
  return ended;
}

it('send: an account with a memo, a new account, an address with a number, a contract, a request', async () => {
  const memo = await pays(other.publicKey(), '2', { text: '104', type: 'id' });
  if (!('hash' in memo) || !memo.hash) throw new Error('not sent');
  expect(await horizon.transactions().transaction(memo.hash).call()).toMatchObject({ successful: true, memo: '104', memo_type: 'id' });

  const fresh = Keypair.random().publicKey();
  expect(await pays(fresh, '0.5')).toMatchObject({ ok: false, why: expect.stringContaining('at least 1 XLM') });
  expect(await pays(fresh, '1.5')).toMatchObject({ is: 'sent' });
  expect((await horizon.loadAccount(fresh)).balances[0].balance).toBe('1.5000000');

  const numbered = new MuxedAccount(new Account(other.publicKey(), '0'), '7').accountId();
  const paid = await pays(`https://app.useveilapp.xyz/pay/${numbered}?n=testnet&asset=XLM&amount=3`, '');
  if (!('hash' in paid) || !paid.hash) throw new Error('not sent');
  const { records } = await horizon.operations().forTransaction(paid.hash).call();
  expect(records[0]).toMatchObject({ to: other.publicKey(), to_muxed_id: '7', amount: '3.0000000' });

  expect(await pays(StrKey.encodeContract(Buffer.alloc(32, 5)), '1')).toMatchObject({ is: 'sent' });
  expect(await pays(`web+stellar:pay?destination=${other.publicKey()}&amount=4&memo=Rent`, '')).toMatchObject({ is: 'sent' });
});

it('send: a memo is asked for where the account says so', async () => {
  // SEP-29: the account itself says that it needs one.
  const { Networks, Operation, TransactionBuilder } = await import('@stellar/stellar-sdk');
  const tx = new TransactionBuilder(await horizon.loadAccount(other.publicKey()), { fee: '1000', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.manageData({ name: 'config.memo_required', value: '1' }))
    .setTimeout(60)
    .build();
  tx.sign(other);
  await horizon.submitTransaction(tx);
  expect(await pays(other.publicKey(), '1')).toMatchObject({ ok: false, memo: true });
  expect(await pays(other.publicKey(), '1', { text: '9', type: 'text' })).toMatchObject({ is: 'sent' });
});

it('send: a swap gives what the ledger says, and all of it can be sent', async () => {
  const [xlm, usdc] = swapping.swapCoins('testnet');
  const price = await swapping.readPrice({ account: me.publicKey(), from: xlm, to: usdc, pays: 100_000_000n });
  said('Price', { gets: price.gets, least: price.least, costs: price.costs, unmeasured: price.unmeasured, veilFee: price.veilFee });
  const ended = await swapping.swap(price, nothing);
  said('Swapped', ended);
  if (ended.is !== 'sent') throw new Error('not swapped');
  expect(ended.value).toBeGreaterThanOrEqual(price.least);
  const now = (await sending.readSend())!;
  expect(now.coins.find(({ code }) => code === 'USDC')?.spending).toBe(ended.value);
  // "Max" is an amount that goes through.
  const most = sending.formatUnits(now.coins[0].spending);
  expect(await pays(Keypair.random().publicKey(), most)).toMatchObject({ is: 'sent' });
  expect((await sending.readSend())!.coins[0].spending).toBe(0n);
});
