/**
 * The activity feed learns that a transfer became a cash-out from the list of
 * deposit addresses this wallet has paid. Home stays mounted, so a cash-out made
 * in this session only gets its label if the list can tell listening views about
 * the new address. These pin that it does, that it says it once per address, and
 * that an unsubscribed listener hears nothing.
 */

import { Keypair } from '@stellar/stellar-sdk';

const store: Record<string, string> = {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (k: string) => store[k] ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    store[k] = v;
  }),
  removeItem: jest.fn(async (k: string) => {
    delete store[k];
  }),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const offramp = require('../offramp') as typeof import('../offramp');

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
});

describe('deposit address subscription', () => {
  it('tells a listener about a newly remembered address', async () => {
    const listener = jest.fn();
    const unsubscribe = offramp.subscribeDepositAddresses(listener);

    const address = Keypair.random().publicKey();
    await offramp.rememberDepositAddress(address);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith([address]);
    await expect(offramp.knownDepositAddresses()).resolves.toEqual([address]);

    unsubscribe();
  });

  it('does not repeat an address it already knows', async () => {
    const listener = jest.fn();
    const unsubscribe = offramp.subscribeDepositAddresses(listener);

    const first = Keypair.random().publicKey();
    const second = Keypair.random().publicKey();
    await offramp.rememberDepositAddress(first);
    await offramp.rememberDepositAddress(first);
    expect(listener).toHaveBeenCalledTimes(1);

    // A newer address goes to the front, so the feed can match it at once.
    await offramp.rememberDepositAddress(second);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith([second, first]);

    unsubscribe();
  });

  it('says nothing to a listener after it unsubscribes', async () => {
    const listener = jest.fn();
    const unsubscribe = offramp.subscribeDepositAddresses(listener);
    unsubscribe();

    await offramp.rememberDepositAddress(Keypair.random().publicKey());
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps returning a plain list of addresses', async () => {
    await expect(offramp.knownDepositAddresses()).resolves.toEqual([]);
    const address = Keypair.random().publicKey();
    await offramp.rememberDepositAddress(address);
    const known = await offramp.knownDepositAddresses();
    expect(Array.isArray(known)).toBe(true);
    expect(known).toEqual([address]);
  });
});
