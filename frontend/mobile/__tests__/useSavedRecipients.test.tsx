import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * The hook behind the saved-recipient lists (#1428). It must only ever show
 * and write the list of the wallet that is active right now, so a wallet
 * switch on the same phone never surfaces someone else's bank details.
 */

const mockWallet = { current: null as string | null };
jest.mock('../lib/walletStore', () => ({
  getWalletAddress: jest.fn(async () => mockWallet.current),
}));
jest.mock('../lib/network', () => ({ getNetworkName: () => 'testnet' }));

// Run the focus effect like a mount, and again whenever the test re-focuses.
const mockFocus: { run: (() => void) | null } = { run: null };
jest.mock('expo-router', () => {
  const { useEffect } = require('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      mockFocus.run = () => {
        effect();
      };
      useEffect(effect, [effect]);
    },
  };
});

import { useSavedRecipients } from '../hooks/useSavedRecipients';
import { loadSavedRecipients, saveRecipient, type BankRecipient } from '../lib/savedRecipients';

// Made-up placeholders.
const WALLET_A = 'CWALLETAPLACEHOLDER';
const WALLET_B = 'CWALLETBPLACEHOLDER';
const bankA: BankRecipient = {
  kind: 'bank',
  bankCode: '001',
  bankName: 'Example Bank',
  accountNumber: '0000000001',
  accountName: 'Sample One',
};
const bankB: BankRecipient = { ...bankA, accountNumber: '0000000002', accountName: 'Sample Two' };

type Renderer = {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (el: unknown) => unknown;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

type Hook = ReturnType<typeof useSavedRecipients<'bank'>>;
const latest: { value: Hook | null } = { value: null };
function Probe() {
  latest.value = useSavedRecipients('bank');
  return null;
}

async function flush() {
  await renderer.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockWallet.current = null;
  latest.value = null;
});

it("shows only the active wallet's list and drops it after a wallet switch", async () => {
  await saveRecipient(WALLET_A, bankA);
  mockWallet.current = WALLET_A;

  await renderer.act(async () => {
    renderer.create(<Probe />);
  });
  await flush();
  expect(latest.value?.recipients).toEqual([bankA]);

  // Another wallet becomes active and the screen is focused again.
  mockWallet.current = WALLET_B;
  await renderer.act(async () => {
    mockFocus.run?.();
  });
  await flush();
  expect(latest.value?.recipients).toEqual([]);
});

it('saves into the wallet that is active at the time of the payment', async () => {
  mockWallet.current = WALLET_A;
  await renderer.act(async () => {
    renderer.create(<Probe />);
  });
  await flush();

  mockWallet.current = WALLET_B;
  await renderer.act(async () => {
    await latest.value?.save(bankB);
  });

  expect(await loadSavedRecipients(WALLET_A)).toEqual([]);
  expect(await loadSavedRecipients(WALLET_B)).toEqual([bankB]);
});

it('saves nothing when there is no wallet', async () => {
  await renderer.act(async () => {
    renderer.create(<Probe />);
  });
  await flush();
  await renderer.act(async () => {
    await latest.value?.save(bankA);
  });
  expect(await AsyncStorage.getAllKeys()).toEqual([]);
  expect(latest.value?.recipients).toEqual([]);
});
