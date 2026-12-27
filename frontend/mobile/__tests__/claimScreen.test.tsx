import { act, byId, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import { Keypair, Networks } from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';

import ClaimScreen from '../app/claim';
import { hydrateNetwork, setNetwork } from '../lib/network';
import type { Look } from '../services/takeLink';
import { resolveDeepLink } from '../lib/deepLinks';
import { linkText, makeCode, seedOf, type LinkNetwork } from '../shared/lib/linkCode';
import { takeTx } from '../shared/lib/moneyLink';

const bytes = (of: number) => new Uint8Array(16).fill(of);
const linkTo = (network: LinkNetwork, note = '', of = 7) => linkText(makeCode(bytes(of), network, sha256), network, note);
/** The key that a link leads to. */
const keyOn = (network: LinkNetwork, of = 7) => Keypair.fromRawEd25519Seed(Buffer.from(seedOf(bytes(of), network, sha256))).secret();
const OLD = `https://app.useveilapp.xyz/claim/${'0'.repeat(72)}`;
const mockMe = Keypair.random().publicKey();
let mockParams: Record<string, string> = {};
/** Which kinds of money have a wallet here. */
let mockWallets: string[] = [];
let mockLook: Look | Error;
/** What is in a link, by its key, where that is not `mockLook`. */
const mockLooks = new Map<string, Look>();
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
  lookAtLink: async ({ secret }: { secret: string }) => {
    const look = mockLooks.get(secret) ?? mockLook;
    if (look instanceof Error) throw look;
    return look;
  },
  takeLink: (...args: unknown[]) => mockTake(...args),
}));

const ready: Look = { is: 'ready', coin: 'USDC', amount: 50_000_000n, beside: 35_000_000n, forNew: true, lend: 0n, own: false };
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => new Promise((ok) => setTimeout(ok, 2)));
};
let tree: ReturnType<typeof draw> | null = null;
afterEach(() => act(() => tree?.unmount()));
const paramsOf = (link: string): Record<string, string> => Object.fromEntries(new URLSearchParams(resolveDeepLink(link).split('?')[1]));
async function open(link = linkTo('testnet', 'For the taxi')): Promise<ReturnType<typeof draw>> {
  mockParams = paramsOf(link);
  await act(async () => {
    tree = draw(<ClaimScreen />);
  });
  await settle();
  return tree!;
}
/** Another link while the page stands: the router keeps the page and changes what it was opened with. */
async function openNext(link: string): Promise<void> {
  mockParams = paramsOf(link);
  tree!.again(<ClaimScreen />);
  await settle();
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
  mockLooks.clear();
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

it('says to whoever took their own link back that the money is with them', async () => {
  mockLook = { is: 'taken-back', hash: 'a', byMe: true };
  mockWallets = ['testnet'];
  const tree = await open();
  expect(says(tree)).toContain('You took it back');
  expect(says(tree)).toContain('The money is in your account.');
  await tap(tree, 'claim-action');
  expect(mockReplace).toHaveBeenCalledWith('/');
});

it('does not say that somebody else has it when this phone has no wallet to compare with', async () => {
  mockLook = { is: 'taken', hash: 'a' };
  const words = says(await open());
  expect(words).toContain('It was taken');
  expect(words).not.toContain('somebody else');
});

describe('a second link, while the page of the first one stands', () => {
  const xlm = (amount: bigint): Look => ({ ...ready, coin: 'XLM', amount, beside: 0n });
  beforeEach(() => {
    mockWallets = ['testnet'];
    mockLooks.set(keyOn('testnet', 1), xlm(30_000_000n));
    mockLooks.set(keyOn('testnet', 2), xlm(50_000_000n));
  });
  const showsTheSecond = async (tree: Tree) => {
    await openNext(linkTo('testnet', 'For lunch', 2));
    expect(byId(tree, 'claim-amount')!.props.accessibilityLabel).toBe('5 XLM');
    expect(byId(tree, 'claim-note')!.children.join('')).toBe('“For lunch”');
    await tap(tree, 'claim-take');
    expect(mockTake.mock.calls.at(-1)![0]).toEqual({ network: 'testnet', secret: keyOn('testnet', 2), balanceId: null });
  };
  it('shows the second and takes the second when the first was only looked at', async () => {
    const tree = await open(linkTo('testnet', 'For the taxi', 1));
    expect(byId(tree, 'claim-amount')!.props.accessibilityLabel).toBe('3 XLM');
    await showsTheSecond(tree);
    expect(mockTake).toHaveBeenCalledTimes(1);
  });
  it('and when the first was taken', async () => {
    const tree = await open(linkTo('testnet', 'For the taxi', 1));
    await tap(tree, 'claim-take');
    expect(says(tree)).toContain('It is yours');
    await showsTheSecond(tree);
    expect(mockTake).toHaveBeenCalledTimes(2);
  });
  it('and when there was nothing in the first', async () => {
    mockLooks.set(keyOn('testnet', 1), { is: 'taken-back', hash: 'a' });
    const tree = await open(linkTo('testnet', '', 1));
    expect(says(tree)).toContain('There is nothing in it now');
    await showsTheSecond(tree);
  });
  it('the same page with the same link stays as it is', async () => {
    const tree = await open(linkTo('testnet', '', 1));
    await tap(tree, 'claim-take');
    tree.again(<ClaimScreen />);
    await settle();
    expect(says(tree)).toContain('It is yours');
  });
});

describe('what stays of a link of XLM in a new account', () => {
  const STAYS = '2 XLM of it stay in your account for as long as it is open.';
  it('is told to somebody with no wallet, and to nobody else', async () => {
    mockLook = { ...ready, coin: 'XLM', amount: 25_000_000n, beside: 0n };
    expect(byId(await open(), 'claim-stays')!.children.join('')).toBe(STAYS);
    act(() => tree!.unmount());
    mockLook = ready;
    expect(byId(await open(), 'claim-stays')).toBeUndefined();
    act(() => tree!.unmount());
    [mockLook, mockWallets] = [{ ...ready, coin: 'XLM', amount: 25_000_000n, beside: 0n }, ['testnet']];
    expect(byId(await open(), 'claim-stays')).toBeUndefined();
  });
  it.each([
    // What is typed for somebody who has Veil can be 1 XLM, and 0.6 goes with it.
    [16_000_000n, '1 XLM of it stays in your account for as long as it is open.'],
    [20_499_999n, '1 XLM of it stays in your account for as long as it is open.'],
    // From here on Home can write its two notes on the account, with the fees of both.
    [20_500_000n, STAYS],
  ])('is what the account keeps of that sum: %s', async (amount, said) => {
    mockLook = { ...ready, coin: 'XLM', amount, beside: 0n };
    expect(byId(await open(), 'claim-stays')!.children.join('')).toBe(said);
  });
  it('is not said of an older test link, whose sum can be less than that', async () => {
    mockLook = { is: 'ready', coin: 'XLM', amount: 10_000_000n, beside: 0n, forNew: false, lend: 15_000_000n, own: false };
    const tree = await open();
    expect(byId(tree, 'claim-make')).toBeDefined();
    expect(byId(tree, 'claim-stays')).toBeUndefined();
  });
  it('is never more than what comes: a new account takes a link with 2 XLM and the fee in it, or with less when the sender keeps the reserve', () => {
    const [at, sender] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
    const take = (balance: string, more: object = {}) =>
      takeTx({
        link: { account_id: at, sequence: '1', subentry_count: 0, balances: [{ asset_type: 'native', balance }], signers: [{ key: at, weight: 1 }], ...more },
        taker: null, to: mockMe, base: 5_000_000n, feeEach: '100', passphrase: Networks.TESTNET, until: 0,
      });
    expect(() => take('2.0000199')).toThrow('too-little');
    expect(take('2.0000200').fee).toBe('200');
    // As one is made for somebody who has Veil.
    const kept = { subentry_count: 1, num_sponsored: 3, signers: [{ key: sender, weight: 1, sponsor: sender }, { key: at, weight: 1 }] };
    expect(take('1.6', kept).operations.slice(1)).toMatchObject([{ type: 'createAccount', startingBalance: '1.0000000' }, { type: 'accountMerge', destination: mockMe }]);
  });
});

it('says that it was not read, and not that there is nothing', async () => {
  mockLook = new Error('Network request failed');
  const tree = await open();
  expect(says(tree)).toContain('Not read yet');
  mockLook = ready;
  await tap(tree, 'claim-action');
  expect(byId(tree, 'claim-make')).toBeDefined();
});
