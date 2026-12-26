/**
 * The names screen shows the name its user already holds.
 *
 * It opened on a bare claim form for the holder of `jack` (2026-11-11), which
 * reads as "you have no name". These pin what the holder sees instead: the
 * name, how long it is theirs, and the address it resolves to, and that a list
 * which could not be read says so rather than looking empty.
 */

import { act, byId, byLabel, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import { Keypair, StrKey } from '@stellar/stellar-sdk';

const mockWallet = StrKey.encodeContract(Buffer.alloc(32, 7));
const mockSpending = Keypair.random().publicKey();
const mockLoadOwnedNames = jest.fn();

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { back: jest.fn(), canGoBack: () => true, push: jest.fn(), replace: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'mainnet' }) }));
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }), isDark: false }),
}));
jest.mock('../lib/ownAddresses', () => ({
  getOwnAddresses: jest.fn(async () => ({ wallet: mockWallet, spending: mockSpending })),
}));
let mockRegistry: string | null = 'CREGISTRY';
jest.mock('../lib/veilIans', () => ({ namesContractId: () => mockRegistry }));
const mockState = jest.fn();
const mockQuote = jest.fn();
const mockBalance = jest.fn();
const mockRegister = jest.fn();
jest.mock('../lib/ownedNames', () => ({
  ...jest.requireActual('../lib/ownedNames'),
  loadOwnedNames: (...args: unknown[]) => mockLoadOwnedNames(...args),
  rememberOwnName: jest.fn(async () => undefined),
}));
jest.mock('../lib/names', () => ({
  ...jest.requireActual('../lib/names'),
  nameState: (...args: unknown[]) => mockState(...args),
  quoteFromChain: (...args: unknown[]) => mockQuote(...args),
  usdcBalance: (...args: unknown[]) => mockBalance(...args),
}));

jest.mock('../services/takeName', () => ({ takeName: (...args: unknown[]) => mockRegister(...args) }));
const mockSettle = jest.fn();
const mockNoted = jest.fn();
jest.mock('../services/orderPay', () => ({ settleOrder: (...args: unknown[]) => mockSettle(...args), orderNoted: async (...args: unknown[]) => mockNoted(...args) }));

import NamesScreen from '../app/names';
import { formatNameDate } from '../lib/ownedNames';

const text = (tree: Tree) => wordsOf(tree).join(' ');
const wait = async (ms = 0) => act(async () => new Promise((ok) => setTimeout(ok, ms)));

async function open(): Promise<Tree> {
  const tree = draw(<NamesScreen />);
  await wait(5);
  await wait(5);
  return tree;
}
const close = async (tree: Tree) => act(() => tree.unmount());

const EXPIRES = 1825768862;

beforeEach(() => {
  mockRegistry = 'CREGISTRY';
  mockLoadOwnedNames.mockReset().mockResolvedValue({ names: [], complete: true });
  mockState.mockReset().mockResolvedValue('available');
  mockQuote.mockReset().mockResolvedValue(null);
  mockBalance.mockReset().mockResolvedValue(null);
  mockRegister.mockReset();
  mockSettle.mockReset().mockResolvedValue({ is: 'nothing' });
  mockNoted.mockReset();
});

describe('names screen: the name you already hold', () => {
  

  it('shows a name held on the spending account, its term, and where it resolves', async () => {
    mockLoadOwnedNames.mockResolvedValue({
      names: [{ name: 'jack', pointsAt: mockSpending, account: 'spending', expiresAt: EXPIRES }],
      complete: true,
    });

    const tree = await open();
    expect(byId(tree, 'names-owned-jack')).toBeTruthy();
    const shown = text(tree);
    expect(shown).toContain('You hold');
    expect(shown).toContain('jack*useveilapp.xyz');
    expect(shown).toContain(`Yours until ${formatNameDate(EXPIRES)}.`);
    expect(shown).toContain('comes into your spending account');
    // The whole address, never a shortened one.
    expect(shown.replace(/ /g, '')).toContain(mockSpending);

    expect(mockLoadOwnedNames).toHaveBeenCalledWith({ wallet: mockWallet, spending: mockSpending });
    expect(byId(tree, 'names-owned-unchecked')).toBeUndefined();
    await close(tree);
  });

  it('says wallet when that is where the name points', async () => {
    mockLoadOwnedNames.mockResolvedValue({
      names: [{ name: 'ada', pointsAt: mockWallet, account: 'wallet', expiresAt: null }],
      complete: true,
    });

    const tree = await open();
    const shown = text(tree);
    expect(shown).toContain('comes into your wallet');
    expect(shown.replace(/ /g, '')).toContain(mockWallet);
    // An expiry that could not be read is left out, not invented.
    expect(shown).not.toContain('Yours until');
    await close(tree);
  });

  it('says it could not check, rather than looking like no name is held', async () => {
    mockLoadOwnedNames.mockResolvedValue({ names: [], complete: false });

    const tree = await open();
    expect(byId(tree, 'names-owned-unchecked')).toBeTruthy();
    await close(tree);
  });

  it('shows nothing extra to somebody who holds no name', async () => {
    mockLoadOwnedNames.mockResolvedValue({ names: [], complete: true });

    const tree = await open();
    expect(byId(tree, 'names-owned-unchecked')).toBeUndefined();
    expect(text(tree)).not.toContain('You hold');
    await close(tree);
  });
});

describe('taking a name', () => {
  const write = async (tree: Tree, words: string) => {
    act(() => tree.root.findAll((n) => n.props.testID === 'names-field' && typeof n.props.onChangeText === 'function').pop()!.props.onChangeText(words));
    await wait(400);
  };

  it('says the price that the registry asks, and is teal when it is taken', async () => {
    mockQuote.mockResolvedValue(20_000_000n);
    mockBalance.mockResolvedValue(50_000_000n);
    mockRegister.mockResolvedValue({ is: 'went-through', hash: 'ab' });
    const tree = await open();
    await write(tree, 'kemi');
    expect(text(tree)).toContain('kemi*useveilapp.xyz is free.');
    expect(byLabel(tree, 'Take it for 2 USDC')).toBeTruthy();
    press(tree, 'names-take');
    await wait(5);
    expect(mockRegister).toHaveBeenCalledWith(mockWallet, 'kemi', 1);
    expect(byId(tree, 'names-bought')).toBeTruthy();
    await close(tree);
  });

  it('offers no name while nobody knows what became of the last one, and goes on by itself', async () => {
    mockSettle.mockResolvedValue({ is: 'not-yet', orderId: 'kemi', hash: 'ab' });
    let tree = await open();
    expect(byId(tree, 'names-doubt')).toBeTruthy();
    expect(text(tree)).toContain('Do not take a name again');
    await close(tree);

    mockSettle.mockResolvedValue({ is: 'went-through', orderId: 'kemi', hash: 'ab' });
    tree = await open();
    expect(byId(tree, 'names-bought')).toBeTruthy();
    expect(text(tree)).toContain('kemi*useveilapp.xyz instead of 56 letters.');
    // What it cost is not known here, so it is not said.
    expect(text(tree)).not.toContain('You paid');
    expect(mockNoted).toHaveBeenCalledWith('name', 'ab');
    await close(tree);
  });

  it('a payment that was sent and not confirmed is never called refused', async () => {
    mockQuote.mockResolvedValue(20_000_000n);
    mockBalance.mockResolvedValue(50_000_000n);
    mockRegister.mockImplementation(async () => {
      mockSettle.mockResolvedValue({ is: 'not-yet', orderId: 'kemi', hash: 'ab' });
      return { is: 'not-yet', hash: 'ab' };
    });
    const tree = await open();
    await write(tree, 'kemi');
    press(tree, 'names-take');
    await wait(5);
    expect(byId(tree, 'names-doubt')).toBeTruthy();
    expect(byId(tree, 'names-take')).toBeUndefined();
    await close(tree);
  });

  it('cannot be pressed without a price, without enough, or when nobody knows whether it is free', async () => {
    const off = (tree: Tree) => byId(tree, 'names-take')!.props.accessibilityState.disabled;
    let tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(byId(tree, 'names-price')).toBeUndefined();
    await close(tree);

    mockQuote.mockResolvedValue(20_000_000n);
    mockBalance.mockResolvedValue(10_000_000n);
    tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(byId(tree, 'names-why')).toBeTruthy();
    await close(tree);

    mockBalance.mockResolvedValue(50_000_000n);
    mockState.mockResolvedValue('unknown');
    tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(text(tree)).toContain('That does not mean that it is.');
    await close(tree);
  });

  it('has no form where there is no registry', async () => {
    mockRegistry = null;
    const tree = await open();
    expect(byId(tree, 'names-real-money')).toBeTruthy();
    expect(byId(tree, 'names-field')).toBeUndefined();
    await close(tree);
  });
});
