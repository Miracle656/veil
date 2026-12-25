/** Whichever screen gives this phone a new spending key, the one before it stays on the phone. */
const mockStore = new Map<string, string>();
let mockRefuses: string | null = null;
/** Whose reading fails, as Android's does now and then. */
let mockUnread: string | null = null;

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => {
    if (mockUnread && key.startsWith(mockUnread)) throw new Error('keystore');
    return mockStore.get(key) ?? null;
  }),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (mockRefuses && key.startsWith(mockRefuses)) throw new Error('keystore');
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));

import { Keypair } from '@stellar/stellar-sdk';

import { createClassicWallet, importClassicWallet } from '../classicWallet';
import { SecureKey } from '../storage';
import {
  getRetiredFeePayerSecrets,
  getSignerSecret,
  getWalletAddress,
  hasUsableWallet,
  setSignerSecret,
} from '../walletStore';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  mockStore.clear();
  mockRefuses = null;
  mockUnread = null;
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

it('has nothing to keep for the first wallet, or for the same key again', async () => {
  const key = Keypair.random().secret();
  await setSignerSecret(key);
  await setSignerSecret(key);
  expect(await getRetiredFeePayerSecrets()).toEqual([]);
});

it.each([
  ['a new keypair', () => createClassicWallet()],
  ['a key typed in', () => importClassicWallet(Keypair.random().secret())],
])('keeps the key before it: %s', async (_name, next) => {
  const before = await createClassicWallet();
  const beforeKey = (await getSignerSecret()) as string;

  const after = await next();

  expect(after.address).not.toBe(before.address);
  expect(await getWalletAddress()).toBe(after.address);
  expect(await getRetiredFeePayerSecrets()).toEqual([beforeKey]);
});

it('changes nothing when the old key cannot be kept', async () => {
  const before = await createClassicWallet();
  const beforeKey = await getSignerSecret();
  mockRefuses = SecureKey.retiredFeePayers;

  await expect(createClassicWallet()).rejects.toThrow();

  expect(await getSignerSecret()).toBe(beforeKey);
  expect(await getWalletAddress()).toBe(before.address);
});

describe('while the phone cannot read its secure store', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it('no key is written over another', async () => {
    await createClassicWallet();
    const beforeKey = await getSignerSecret();
    mockUnread = SecureKey.signerSecret;
    await expect(setSignerSecret(Keypair.random().secret())).rejects.toThrow('safe store');
    mockUnread = null;
    expect(await getSignerSecret()).toBe(beforeKey);
  });

  it('nor the list of the keys that were kept', async () => {
    const [first, second] = [Keypair.random().secret(), Keypair.random().secret()];
    await setSignerSecret(first);
    await setSignerSecret(second);
    mockUnread = SecureKey.retiredFeePayers;
    await expect(setSignerSecret(Keypair.random().secret())).rejects.toThrow('safe store');
    mockUnread = null;
    expect(await getRetiredFeePayerSecrets()).toEqual([first]);
    expect(await getSignerSecret()).toBe(second);
    // A list that is there and cannot be understood is not an empty one.
    mockStore.set(SecureKey.retiredFeePayers, '["cut of');
    await expect(setSignerSecret(Keypair.random().secret())).rejects.toThrow();
    expect(mockStore.get(SecureKey.retiredFeePayers)).toBe('["cut of');
  });

  it('it is not said that there is no wallet', async () => {
    await createClassicWallet();
    mockUnread = SecureKey.walletAddress;
    await expect(hasUsableWallet()).rejects.toThrow('safe store');
  });
});
