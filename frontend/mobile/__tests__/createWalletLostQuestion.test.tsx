/**
 * Making a wallet when Android throws the phone's question away: Home while the sheet is
 * open, then Veil's icon. The page says so, the button is there again, and however often it
 * is pressed there is one wallet in the end. Everything is real but the phone and the network.
 */
import { act, byId, draw, press, SMALL, wordsOf } from '../components/kit/testing';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { generateKeyPairSync } from 'crypto';
import { AppState, type AppStateStatus } from 'react-native';

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecure.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockSecure.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockSecure.delete(key)),
}));
jest.mock('expo-crypto', () => ({ getRandomBytes: (n: number) => new Uint8Array(jest.requireActual('crypto').randomBytes(n)) }));
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../lib/testnetWallet', () => ({ createTestnetWallet: jest.fn(), fundWithFriendbot: async () => true }));
jest.mock('../lib/walletBreadcrumbs', () => ({ writeBreadcrumbs: async () => undefined }));
/** The questions of the phone, in order, each open until it is answered. */
const mockAsked: { what: 'create' | 'get'; answer: (value: unknown) => void }[] = [];
const mockSheet = (what: 'create' | 'get') => new Promise((answer) => mockAsked.push({ what, answer }));
jest.mock('react-native-passkeys', () => ({ isSupported: () => true, create: () => mockSheet('create'), get: () => mockSheet('get') }));

import CreateWallet from '../app/create-wallet';
import { WalletProvider } from '../components/WalletProvider';
import { getSdkItem, SDK_ADDRESS, SDK_KEY_ID } from '../lib/sdkStorage';
import { getPasskeyId, getWalletAddress } from '../lib/walletStore';

const heard = new Set<(state: AppStateStatus) => void>();
const phone = (state: AppStateStatus) => [...heard].forEach((hear) => hear(state));
const pass = (ms = 50) => act(async () => jest.advanceTimersByTimeAsync(ms));
const homeAndIcon = async () => {
  phone('background');
  await pass(20_000);
  phone('active');
  await pass(5_100);
};
/** What a phone gives back for a new passkey, and for the secret that pays the wallet's fees. */
const passkey = (id: string) => {
  const spki = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' });
  return { id, response: { clientDataJSON: 'e30', getPublicKey: () => spki.toString('base64url') } };
};
const secret = { id: 'any', clientExtensionResults: { prf: { results: { first: Buffer.alloc(32, 5).toString('base64url') } } } };
const answer = async (what: 'create' | 'get', value: unknown) => {
  const { what: open, answer: give } = mockAsked[mockAsked.length - 1];
  expect(open).toBe(what);
  give(value);
  await pass();
};
const label = (tree: ReturnType<typeof draw>, id: string) => byId(tree, id)?.props.accessibilityLabel;

beforeEach(async () => {
  mockAsked.length = 0;
  mockSecure.clear();
  mockReplace.mockClear();
  await AsyncStorage.clear();
  jest.useFakeTimers();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_, hear) => {
    heard.add(hear);
    return { remove: () => void heard.delete(hear) } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
const open = async () => {
  const tree = draw(<WalletProvider><CreateWallet /></WalletProvider>, SMALL);
  await pass();
  return tree;
};

it('says that the question got no answer, and pressing again makes one wallet', async () => {
  const tree = await open();
  press(tree, 'create-passkey-button');
  await pass();
  expect(label(tree, 'create-passkey-button')).toBe('Your phone is making it');
  await homeAndIcon();
  expect(wordsOf(tree)).toContain('The question about your passkey got no answer. Try again.');
  expect(label(tree, 'create-passkey-button')).toBe('Make my passkey');
  expect(await AsyncStorage.getAllKeys()).toEqual([]);

  press(tree, 'create-passkey-button');
  await pass();
  const late = mockAsked[0].answer;
  await answer('create', passkey('second'));
  // The passkey of the first question comes too late to become anything.
  late(passkey('first'));
  await answer('get', secret);
  expect(mockReplace).toHaveBeenCalledWith('/dashboard');
  expect(mockAsked.map(({ what }) => what)).toEqual(['create', 'create', 'get']);
  expect(await getPasskeyId()).toBe('second');
  expect(await getSdkItem(SDK_KEY_ID)).toBe('second');
  expect(await getWalletAddress()).toBe(await getSdkItem(SDK_ADDRESS));
});

it('keeps the passkey when the second question is lost, and asks only that one again', async () => {
  const tree = await open();
  press(tree, 'create-passkey-button');
  await pass();
  await answer('create', passkey('mine'));
  const address = await getSdkItem(SDK_ADDRESS);
  // It is asked twice before the page says that the phone asks twice.
  await homeAndIcon();
  await homeAndIcon();
  expect(wordsOf(tree)).toContain('Your phone asks twice');
  expect(await getWalletAddress()).toBeNull();
  press(tree, 'create-wallet-retry-recovery-precommit');
  await pass();
  await answer('get', secret);
  expect(mockReplace).toHaveBeenCalledWith('/dashboard');
  expect(mockAsked.map(({ what }) => what)).toEqual(['create', 'get', 'get', 'get']);
  expect(await getPasskeyId()).toBe('mine');
  expect(await getWalletAddress()).toBe(address);
});
