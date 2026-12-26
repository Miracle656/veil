/** Recovery servers: one that waits is finished on the money it was asked for, and the other money is at hand meanwhile. */
import { act, byId, draw, press, wordsOf } from '../components/kit/testing';

const mockReplace = jest.fn();
jest.mock('expo-router', () => {
  const router = { push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: (to: string) => mockReplace(to) };
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
const mockSafe = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockSafe.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockSafe.set(key, value),
  deleteItemAsync: async (key: string) => void mockSafe.delete(key),
}));
const mockFinish = jest.fn();
jest.mock('../lib/recovery', () => ({
  ...jest.requireActual('../lib/recovery'),
  listRecoveryServerUrls: async () => ['https://one.example'],
  resolveRecoveryServers: async () => ({ servers: [{ baseUrl: 'https://one.example', signerKey: 'G' }], answers: [], failures: [] }),
  finalizeSignerRebind: () => mockFinish(),
  walletHasSigner: async () => true,
}));

import { StrKey } from '@stellar/stellar-sdk';

import Recover from '../app/recover';
import { getNetworkName, setNetwork } from '../lib/network';
import { savePendingRecovery } from '../lib/recovery';

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
};
beforeEach(async () => {
  jest.clearAllMocks();
  mockSafe.clear();
  mockSafe.set('invisible_wallet_address', 'C1');
  mockSafe.set('veil_signer_secret', 'S1');
  await savePendingRecovery({ network: 'mainnet', walletAddress: StrKey.encodeContract(Buffer.alloc(32, 9)), recoveryAddress: StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 9)), credentialId: 'A', publicKeyHex: '04'.padEnd(130, '1'), requestedAt: 1, unlockAt: 2, txHash: 'x' });
});

it('is finished on the money it was asked for', async () => {
  await setNetwork('testnet');
  let on = '';
  mockFinish.mockImplementation(async () => {
    on = getNetworkName();
    return { hash: 'ab' };
  });
  const tree = draw(<Recover />);
  await settle();
  // The app is on its test money, and to look changes nothing.
  expect(getNetworkName()).toBe('testnet');
  expect(byId(tree, 'recover-other')).toBeUndefined();
  press(tree, 'recover-again');
  press(tree, 'recover-next');
  await settle();
  press(tree, 'recover-next');
  await settle();
  press(tree, 'recover-next');
  await settle();
  expect(on).toBe('mainnet');
  expect(mockSafe.get('invisible_wallet_address')).toBe('C1');
  expect(wordsOf(tree)).toContain('Your new passkey opens it');
  act(() => tree.unmount());
});

it('leaves the test money a press away while it waits', async () => {
  await setNetwork('mainnet');
  const tree = draw(<Recover />);
  await settle();
  press(tree, 'recover-other');
  await settle();
  expect(getNetworkName()).toBe('testnet');
  expect(mockReplace).toHaveBeenCalledWith('/');
  act(() => tree.unmount());
});
