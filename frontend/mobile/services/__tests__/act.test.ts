/** What every action of the services goes through: one network, one account, one at a time, and an honest end. */
import { Keypair } from '@stellar/stellar-sdk';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
const mockPrompt = jest.fn(async () => {});
jest.mock('../../lib/passkey', () => ({ requirePasskey: () => mockPrompt() }));

import { NETWORK_HELD_MESSAGE, clearNetworkOverride, getNetworkName, hydrateNetwork, setNetwork } from '../../lib/network';
import { PasskeyCeremonyError } from '../../lib/passkeyOutcome';
import { requirePasskey } from '../../shared/lib/passkeyAuth';
import { getFeePayerKeypair } from '../../shared/lib/passkeySigner';
import { NOT_TAKEN_MESSAGE } from '../../shared/lib/submitClassic';
import { UnconfirmedTransactionError } from '../../shared/lib/txUnconfirmed';
import { OTHER_ACCOUNT, OTHER_NETWORK, act, type Doing, type Ticket } from '../act';
import { say } from '../say';

const HASH = 'ab'.repeat(32);
const key = Keypair.random();
const ticket: Ticket = { network: 'testnet', account: key.publicKey() };

let seen: string[];
const see = (doing: Doing<unknown>) => void seen.push(doing.is);

beforeEach(async () => {
  seen = [];
  mockPrompt.mockReset().mockResolvedValue(undefined);
  mockSecure.clear();
  mockSecure.set('veil_signer_secret', key.secret());
  mockSecure.set('veil_signer_secret_mainnet', key.secret());
  await hydrateNetwork();
  await clearNetworkOverride();
});

const send = async () => {
  await requirePasskey();
  getFeePayerKeypair();
  return { hash: HASH, value: 7 };
};

it('says each step, and ends with the hash and where to look at it', async () => {
  const end = await act(ticket, see, send);
  expect(seen).toEqual(['checking', 'passkey', 'sending', 'sent']);
  expect(end).toEqual({ is: 'sent', network: 'testnet', hash: HASH, link: `https://stellar.expert/explorer/testnet/tx/${HASH}`, value: 7 });
});

it('sends nothing for a network the app is no longer on, though the account is the same', async () => {
  await setNetwork('mainnet');
  const work = jest.fn(send);
  expect(await act(ticket, see, work)).toEqual({ is: 'refused', message: OTHER_NETWORK });
  expect(work).not.toHaveBeenCalled();
  expect(mockPrompt).not.toHaveBeenCalled();
});

it('sends nothing from another account than the one shown', async () => {
  const work = jest.fn(send);
  expect(await act({ ...ticket, account: Keypair.random().publicKey() }, see, work)).toEqual({ is: 'refused', message: OTHER_ACCOUNT });
  expect(work).not.toHaveBeenCalled();
});

it('keeps the app on the network until it has ended', async () => {
  let refused: unknown;
  mockPrompt.mockImplementation(async () => {
    refused = await setNetwork('mainnet').catch((error: Error) => error.message);
  });
  await act(ticket, see, send);
  expect(refused).toBe(NETWORK_HELD_MESSAGE);
  expect(getNetworkName()).toBe('testnet');
  await setNetwork('mainnet');
  expect(getNetworkName()).toBe('mainnet');
});

it('does one thing at a time', async () => {
  let other: unknown;
  mockPrompt.mockImplementationOnce(async () => {
    other = await act(ticket, () => {}, send);
  });
  expect(await act(ticket, see, send)).toMatchObject({ is: 'sent' });
  expect(other).toMatchObject({ is: 'refused', message: expect.stringContaining('still sending something else') });
  // And the first one's steps are its own.
  expect(seen).toEqual(['checking', 'passkey', 'sending', 'sent']);
});

it('tells a closed prompt from a failure', async () => {
  mockPrompt.mockRejectedValue(new PasskeyCeremonyError('cancelled', 'Passkey cancelled. Nothing was sent.'));
  expect(await act(ticket, see, send)).toEqual({ is: 'cancelled', message: 'Passkey cancelled. Nothing was sent.' });
  expect(seen).toEqual(['checking', 'passkey', 'cancelled']);
});

it('never says that one failed which may have gone through', async () => {
  const end = await act(ticket, see, async () => {
    throw new UnconfirmedTransactionError('timed out', HASH, 1_800_000_000);
  });
  expect(end).toMatchObject({ is: 'unknown', hash: HASH, until: 1_800_000_000, link: expect.stringContaining(HASH) });
  expect((end as { message: string }).message).toContain('may still have gone through');
});

it('gives a sentence, and never what a network library says', async () => {
  const say = async (error: unknown) =>
    ((await act(ticket, () => {}, async () => { throw error; })) as { message: string }).message;
  expect(await say(new Error('The pool is full.'))).toBe('The pool is full.');
  for (const raw of ['Network request failed', 'Request failed with status code 504', 'Unknown', 'HostError: Error(WasmVm, InvalidAction)', 'undefined is not a function']) {
    expect(await say(new Error(raw))).toMatch(/^[A-Z][^:{}#]*\.$/);
    expect(await say(new Error(raw))).not.toContain(raw);
  }
});

it('says when Stellar is asked too often, and never in place of what is said of a payment', () => {
  const busy = (words: string) => say(Object.assign(new Error(words), { response: { status: 429 } }));
  // The SDK takes the words of the answer, and on a phone there are none: it says "Unknown".
  for (const raw of ['Too Many Requests', 'Unknown', '', 'Request failed with status code 429']) expect(busy(raw)).toBe('Stellar is asked too often just now. Try again in a minute.');
  expect(busy(NOT_TAKEN_MESSAGE)).toBe(NOT_TAKEN_MESSAGE);
});
