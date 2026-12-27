/** The page of a wallet that belongs to several people: what it says of the money in it. */
import { act, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

import MultisigScreen from '../app/multisig';
import { MULTISIG_CONTRACT_STORAGE_KEY, type MultisigDetails } from '../lib/multisig';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true, colors: {} }) }));
let mockBalance: bigint | null;
const mockShared = { contractId: '', owners: [''], threshold: 1 };
jest.mock('../lib/multisig', () => ({
  ...jest.requireActual('../lib/multisig'),
  fetchMultisigDetails: async (): Promise<MultisigDetails> => ({ ...mockShared, balance: mockBalance }),
  fetchProposals: async () => [],
}));

const shared = StrKey.encodeContract(Buffer.alloc(32, 5));
const NOT_READ = 'What is in this wallet could not be read just now.';
let tree: Tree | null = null;
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((ok) => setTimeout(ok, 2)));
};
const says = () => wordsOf(tree!);
beforeEach(async () => {
  Object.assign(mockShared, { contractId: shared, owners: [Keypair.random().publicKey(), Keypair.random().publicKey()], threshold: 2 });
  await AsyncStorage.setItem(MULTISIG_CONTRACT_STORAGE_KEY, shared);
});
afterEach(() => act(() => tree?.unmount()));

it('says that what is in it could not be read, beside who owns it, and reads it again', async () => {
  mockBalance = null;
  tree = draw(<MultisigScreen />);
  await settle();
  expect(says()).toEqual(expect.arrayContaining([NOT_READ, 'Try again', 'To send, there have to approve', '2 of 2']));
  expect(says()).not.toContain('0');
  mockBalance = 500_000_000n;
  press(tree, 'Try again');
  await settle();
  expect(says()).toEqual(expect.arrayContaining(['50', 'XLM', '2 of 2']));
  expect(says()).not.toContain(NOT_READ);
});

it('shows a wallet with nothing in it as that', async () => {
  mockBalance = 0n;
  tree = draw(<MultisigScreen />);
  await settle();
  expect(says()).toContain('0');
  expect(says()).not.toContain(NOT_READ);
});
