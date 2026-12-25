/** Run by scripts/live-testnet.mjs. XLM lent as the old Earn tab did, and taken out as Yield does. Testnet only, with a key made here. */
import { Keypair } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
const mockPrompt = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt(), assertWithPrf: jest.fn() }));

import { getNetworkName, hydrateNetwork } from '../../lib/network';
import { act } from '../../services/act';
import { readLentBefore, takeOutLentBefore } from '../../services/lentBefore';
import { fillWithTestMoney } from '../../services/money';
import { defaultSweepDeps, migrateFeePayerToPasskey } from '../../lib/feePayerSweep';
import { inclusionFee } from '../../lib/fees';
import { record } from '../../services/testing/http';
import { buildBlendSubmit } from '../../shared/lib/blend';
import { getNetwork } from '../../shared/lib/network';
import { getFeePayerKeypair } from '../../shared/lib/passkeySigner';
import { signAndSubmitSorobanXdr } from '../../shared/lib/sorobanTx';
import { checkPoolTransaction } from '../../shared/lib/yield/check';
import { BLEND_LENDING_POOLS_TESTNET, TESTNET_XLM_CONTRACT } from '../../shared/lib/yield/testnet';

const me = Keypair.random();
const said = (what: string, value: unknown) => process.stdout.write(`\n${what}\n${JSON.stringify(value, (_, one) => (typeof one === 'bigint' ? one.toString() : one), 1)}\n`);

it('lent before: XLM in a pool is found and comes out', async () => {
  await hydrateNetwork();
  expect(getNetworkName()).toBe('testnet');
  mockSecure.set('veil_signer_secret', me.secret());
  expect(await fillWithTestMoney(me.publicKey())).toBe(true);
  const ticket = { network: 'testnet' as const, account: me.publicKey() };
  const [pool] = BLEND_LENDING_POOLS_TESTNET;
  const tape = record();
  try {
    expect((await readLentBefore()).lent).toEqual([]);
    const lentIt = await act(ticket, () => {}, async () => {
      const net = getNetwork();
      const at = me.publicKey();
      const xdr = await buildBlendSubmit({ poolId: pool.id, sourceAddress: at, fromAddress: at, toAddress: at, spenderAddress: at, requests: [{ request_type: 0, address: TESTNET_XLM_CONTRACT, amount: 200_000_000n }] });
      const hash = await signAndSubmitSorobanXdr({ xdr, signerSecret: getFeePayerKeypair().secret(), rpcUrl: net.rpcUrl, networkPassphrase: net.networkPassphrase });
      return { hash, value: undefined };
    });
    said('Lent', lentIt);
    expect(lentIt.is).toBe('sent');
    const { lent, unread } = await readLentBefore();
    said('Found', { lent, unread });
    expect(unread).toEqual([]);
    expect(lent).toHaveLength(1);
    // The last look that mainnet has: whether what the SDK builds passes it.
    const request = { request_type: 1, address: lent[0].asset, amount: lent[0].held * 2n };
    const at = me.publicKey();
    const { TransactionBuilder } = jest.requireActual('@stellar/stellar-sdk');
    const xdr = await buildBlendSubmit({ poolId: pool.id, sourceAddress: at, fromAddress: at, toAddress: at, spenderAddress: at, requests: [request] });
    let refusal = '';
    try {
      checkPoolTransaction(TransactionBuilder.fromXDR(xdr, getNetwork().networkPassphrase), { action: 'take-out', pool: pool.id, asset: lent[0].asset, account: at, amount: request.amount });
    } catch (error) {
      refusal = (error as Error).message;
    }
    // Testnet's fees are bid high on purpose: that alone may be said against it.
    expect(refusal).toMatch(/^$|^The network fee asked for/);
    const out = await takeOutLentBefore(lent[0], () => {});
    said('Taken out', out);
    expect(out.is).toBe('sent');
    expect((await readLentBefore()).lent).toEqual([]);
  } finally {
    tape.stop();
  }
});

it('lent by the spending account before: found with the kept key, and comes out to the account in use', async () => {
  await hydrateNetwork();
  const [old, now] = [Keypair.random(), Keypair.random()];
  expect(await fillWithTestMoney(old.publicKey())).toBe(true);
  expect(await fillWithTestMoney(now.publicKey())).toBe(true);
  mockSecure.set('veil_signer_secret', old.secret());
  const [pool] = BLEND_LENDING_POOLS_TESTNET;
  const at = old.publicKey();
  const tape = record();
  try {
    const lentIt = await act({ network: 'testnet', account: at }, () => {}, async () => {
      const net = getNetwork();
      const xdr = await buildBlendSubmit({ poolId: pool.id, sourceAddress: at, fromAddress: at, toAddress: at, spenderAddress: at, requests: [{ request_type: 0, address: TESTNET_XLM_CONTRACT, amount: 200_000_000n }] });
      return { hash: await signAndSubmitSorobanXdr({ xdr, signerSecret: old.secret(), rpcUrl: net.rpcUrl, networkPassphrase: net.networkPassphrase }), value: undefined };
    });
    expect(lentIt.is).toBe('sent');
    // As the app leaves it: the account's XLM has moved, its key is kept, another one is in use.
    const moved = await migrateFeePayerToPasskey({ from: at, fromSecret: old.secret(), to: now.publicKey(), toSecret: now.secret() }, defaultSweepDeps(null, getNetwork(), inclusionFee()));
    said('Moved', moved);
    mockSecure.set('veil_retired_fee_payers', JSON.stringify([old.secret()]));
    mockSecure.set('veil_signer_secret', now.secret());
    const { lent, unread } = await readLentBefore();
    said('Found', { lent, unread });
    expect(lent).toMatchObject([{ account: now.publicKey(), owner: at }]);
    const out = await takeOutLentBefore(lent[0], () => {});
    said('Taken out', out);
    expect(out.is).toBe('sent');
    expect((await readLentBefore()).lent).toEqual([]);
  } finally {
    tape.stop();
  }
});
