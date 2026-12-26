import { act, byId, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import { Keypair } from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';

import ClaimScreen from '../app/claim';
import { hydrateNetwork, setNetwork } from '../lib/network';
import type { Look } from '../services/takeLink';
import { resolveDeepLink } from '../lib/deepLinks';
import { linkText, makeCode, seedOf, type LinkNetwork } from '../shared/lib/linkCode';

const bytes = new Uint8Array(16).fill(7);
const linkTo = (network: LinkNetwork, note = '') => linkText(makeCode(bytes, network, sha256), network, note);
/** The key that a link leads to. */
const keyOn = (network: LinkNetwork) => Keypair.fromRawEd25519Seed(Buffer.from(seedOf(bytes, network, sha256))).secret();
const OLD = `https://app.useveilapp.xyz/claim/${'0'.repeat(72)}`;
const mockMe = Keypair.random().publicKey();
let mockParams: Record<string, string> = {};
/** Which kinds of money have a wallet here. */
let mockWallets: string[] = [];
let mockLook: Look | Error;
const mockTake = jest.fn();
const mockMake = jest.fn();
const mockSignIn = jest.fn();
const mockReplace = jest.fn();

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { push: jest.fn(), replace: (...a: unknown[]) => mockReplace(...a), back: jest.fn(), canGoBack: () => false };
  return { useLocalSearchParams: () => mockParams, useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true, colors: {} }) }));
jest.mock('../components/WalletProvider', () => ({ useWallet: () => ({ wallet: { register: jest.fn() } }) }));
jest.mock('../lib/activity', () => ({ getFeePayerAddress: async () => (mockWallets.length ? mockMe : null) }));
jest.mock('../lib/walletStore', () => ({ hasUsableWallet: async () => mockWallets.length > 0, readSignerSecret: async () => null }));
jest.mock('../lib/whichWallet', () => ({ walletOn: async (network: string) => mockWallets.includes(network) }));
jest.mock('../lib/sdkStorage', () => ({ SDK_KEY_ID: 'x', getSdkItem: async () => null }));
jest.mock('../lib/passkeyLogin', () => ({ loginWithPasskey: () => mockSignIn() }));
jest.mock('../lib/passkeyWallet', () => ({ createPasskeyWallet: () => mockMake(), recreatePasskeyWallet: async () => ({ ok: true, result: await mockMake() }), FEE_PAYER_PRF_SALT: new Uint8Array(1) }));
jest.mock('../services/takeLink', () => ({
  TAKEN_BACK: 'back',
  TAKEN_BY_ANOTHER: 'another',
  lookAtLink: async () => {
    if (mockLook instanceof Error) throw mockLook;
    return mockLook;
  },
  takeLink: (...args: unknown[]) => mockTake(...args),
}));

const ready: Look = { is: 'ready', coin: 'USDC', amount: 50_000_000n, beside: 35_000_000n, forNew: true, lend: 0n, own: false };
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((ok) => setTimeout(ok, 2)));
};
let tree: Tree | null = null;
afterEach(() => act(() => tree?.unmount()));
async function open(link = linkTo('testnet', 'For the taxi')): Promise<Tree> {
  mockParams = Object.fromEntries(new URLSearchParams(resolveDeepLink(link).split('?')[1]));
  await act(async () => {
    tree = draw(<ClaimScreen />);
  });
  await settle();
  return tree!;
}
const says = (tree: Tree) => wordsOf(tree).join(' ');
const tap = async (tree: Tree, id: string) => {
  press(tree, id);
  await settle();
};

beforeEach(async () => {
  await setNetwork('testnet');
  void hydrateNetwork();
  mockWallets = [];
  mockLook = ready;
  for (const mock of [mockTake, mockMake, mockSignIn, mockReplace]) mock.mockReset();
  mockTake.mockImplementation(async (_ref, _ticket, told: (doing: unknown) => void) => {
    const ended = { is: 'sent', network: 'testnet', hash: 'aa', link: null, value: { coin: 'USDC', amount: 50_000_000n, xlm: 35_000_000n } };
    told(ended);
    return ended;
  });
  mockMake.mockImplementation(async () => {
    mockWallets = ['testnet'];
    return { status: 'created', wallet: {} };
  });
});

it('shows somebody with no wallet what is in it, and one press makes the wallet and takes it', async () => {
  const tree = await open();
  expect(byId(tree, 'claim-amount')?.props.accessibilityLabel ?? says(tree)).toContain('5');
  expect(says(tree)).toContain('“For the taxi”');
  expect(says(tree)).toContain('Test money. It has no value.');
  expect(says(tree)).toContain('3.5 XLM comes with it, for fees. That is yours too.');
  expect(mockMake).not.toHaveBeenCalled();
  await tap(tree, 'claim-make');
  expect(mockTake).toHaveBeenCalledWith({ network: 'testnet', secret: keyOn('testnet'), balanceId: null }, { network: 'testnet', account: mockMe }, expect.any(Function), { justMade: true });
  expect(says(tree)).toContain('It is yours');
  expect(says(tree)).toContain('5 USDC is in your wallet.');
});

it('somebody with a wallet takes it into their spending account', async () => {
  mockWallets = ['testnet'];
  const tree = await open();
  expect(byId(tree, 'claim-make')).toBeUndefined();
  await tap(tree, 'claim-take');
  expect(mockTake.mock.calls[0][3]).toEqual({ justMade: false });
  await tap(tree, 'claim-open-wallet');
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it('real money while Veil shows test money: only the button changes that', async () => {
  mockWallets = ['testnet'];
  const tree = await open(linkTo('mainnet'));
  expect(says(tree)).toContain('This is real money, and your Veil shows test money now.');
  expect(byId(tree, 'claim-take')).toBeUndefined();
  expect(byId(tree, 'claim-switch-network')).toBeDefined();
  expect(mockTake).not.toHaveBeenCalled();
});

it('with no wallet at all Veil goes to the money of the link by itself', async () => {
  const tree = await open(linkTo('mainnet'));
  await settle();
  expect(says(tree)).toContain('Real money, on Stellar.');
  expect(byId(tree, 'claim-make')).toBeDefined();
});

it('a link that opens no account offers no new wallet', async () => {
  mockLook = { ...ready, forNew: false, beside: 6_000_000n };
  const tree = await open(linkTo('mainnet'));
  await settle();
  expect(byId(tree, 'claim-make')).toBeUndefined();
  expect(byId(tree, 'claim-mine')).toBeDefined();
  expect(says(tree)).toContain('too little XLM in this link to open an account for you');
});

it('a passkey that cannot come back is told before anything is taken', async () => {
  mockMake.mockResolvedValue({ status: 'unsupported', issue: 'unsupported', keyId: 'k', commit: jest.fn() });
  const tree = await open();
  await tap(tree, 'claim-make');
  expect(says(tree)).toContain('Choose Google Password Manager');
  expect(byId(tree, 'claim-another-passkey')).toBeDefined();
  expect(mockTake).not.toHaveBeenCalled();
});

it.each([
  ['no code', () => linkTo('testnet').split('#')[0], 'Part of the link is missing'],
  ['a code that was cut', () => linkTo('testnet').slice(0, -3), 'Part of the link is missing'],
  ['a code that was changed', () => linkTo('testnet').replace(/..$/, 'zz'), 'A part of it was changed on the way.'],
  ['a code of the other money', () => linkTo('testnet').replace('/mt#', '/m#'), 'It mixes up real money and test money.'],
  ['an older one without its key', () => `${OLD}?network=testnet`, 'Part of the link is missing'],
  ['an older one with another key', () => `${OLD}?network=testnet#s=SABC`, 'A part of it was changed on the way.'],
  ['an older one of no network', () => `${OLD}#s=${keyOn('testnet')}`, 'This link is not right'],
])('says what is wrong with %s, and asks for nothing', async (_name, link, title) => {
  const tree = await open(link());
  expect(says(tree)).toContain(title);
  expect(mockTake).not.toHaveBeenCalled();
});

it('an older link is still opened, with its note', async () => {
  const tree = await open(`${OLD}?network=testnet&note=Taxi#s=${keyOn('testnet')}`);
  expect(says(tree)).toContain('“Taxi”');
  await tap(tree, 'claim-make');
  expect(mockTake.mock.calls[0][0]).toEqual({ network: 'testnet', secret: keyOn('testnet'), balanceId: '0'.repeat(72) });
});

it.each([
  [{ is: 'mine', hash: 'a' }, 'You have it already'],
  [{ is: 'taken', hash: 'a' }, 'Somebody took it'],
  [{ is: 'taken-back', hash: 'a' }, 'There is nothing in it now'],
  [{ is: 'nothing' }, 'There is no money in this link'],
  [{ is: 'other-coin' }, 'Veil does not know this coin'],
] as [Look, string][])('says why there is nothing to take: %p', async (look, title) => {
  mockLook = look;
  mockWallets = ['testnet'];
  expect(says(await open())).toContain(title);
});

it('does not say that somebody else has it when this phone has no wallet to compare with', async () => {
  mockLook = { is: 'taken', hash: 'a' };
  const words = says(await open());
  expect(words).toContain('It was taken');
  expect(words).not.toContain('somebody else');
});

it('says that it was not read, and not that there is nothing', async () => {
  mockLook = new Error('Network request failed');
  const tree = await open();
  expect(says(tree)).toContain('Not read yet');
  mockLook = ready;
  await tap(tree, 'claim-action');
  expect(byId(tree, 'claim-make')).toBeDefined();
});
