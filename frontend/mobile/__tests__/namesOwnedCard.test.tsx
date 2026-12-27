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
import { AppState } from 'react-native';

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
jest.mock('../lib/veilIans', () => ({ ...jest.requireActual('../lib/veilIans'), namesContractId: () => mockRegistry }));
const mockDeploy = jest.fn();
jest.mock('../components/WalletProvider', () => ({ useWallet: () => ({ wallet: { deploy: mockDeploy } }) }));
const mockState = jest.fn();
const mockQuote = jest.fn();
const mockMoney = jest.fn();
const mockTake = jest.fn();
jest.mock('../lib/ownedNames', () => ({
  ...jest.requireActual('../lib/ownedNames'),
  loadOwnedNames: (...args: unknown[]) => mockLoadOwnedNames(...args),
  rememberOwnName: jest.fn(async () => undefined),
}));
jest.mock('../lib/names', () => ({
  ...jest.requireActual('../lib/names'),
  nameState: (...args: unknown[]) => mockState(...args),
  quoteFromChain: (...args: unknown[]) => mockQuote(...args),
}));

jest.mock('../services/takeName', () => ({ ...jest.requireActual('../services/takeName'), readNameMoney: () => mockMoney(), takeName: (...args: unknown[]) => mockTake(...args) }));
const mockSettle = jest.fn();
const mockNoted = jest.fn();
// A look that gets no answer ends sooner here than for a person.
jest.mock('../shared/lib/txUnconfirmed', () => ({ ...jest.requireActual('../shared/lib/txUnconfirmed'), LOOK_LIMIT_MS: 50 }));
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
/** USDC in the wallet and in the spending account. */
const money = (wallet: bigint | null, spending: bigint | null, first: boolean | null = false) => ({
  network: 'mainnet',
  account: mockSpending,
  buyers: [
    { payer: 'wallet', address: mockWallet, usdc: wallet, first },
    { payer: 'spending', address: mockSpending, usdc: spending, first: false },
  ],
  onWebsite: 0n,
});
/** One that is on its way until the test says how it ends. */
function underWay(): (ended: object) => Promise<void> {
  let end: (ended: object) => void;
  mockTake.mockImplementation((_order, _deploy, told) => {
    told({ is: 'sending' });
    return new Promise((ok) => {
      end = (ended) => {
        told(ended);
        ok(ended);
      };
    });
  });
  return (ended) => act(async () => end(ended));
}

beforeEach(() => {
  mockRegistry = 'CREGISTRY';
  mockLoadOwnedNames.mockReset().mockResolvedValue({ names: [], complete: true });
  mockState.mockReset().mockResolvedValue('available');
  mockQuote.mockReset().mockResolvedValue(null);
  mockMoney.mockReset().mockResolvedValue(money(50_000_000n, 0n));
  mockTake.mockReset();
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
  const write = async (tree: Tree, words: string, ms = 400) => {
    act(() => tree.root.findAll((n) => n.props.testID === 'names-field' && typeof n.props.onChangeText === 'function').pop()!.props.onChangeText(words));
    await wait(ms);
  };
  const off = (tree: Tree) => byId(tree, 'names-take')!.props.accessibilityState.disabled;
  const choose = (tree: Tree, years: number) => act(() => tree.root.findAll((n) => n.props.testID === 'names-years' && typeof n.props.onChange === 'function').pop()!.props.onChange(String(years)));

  it('says the price that the registry asks and what the step costs, and is teal when it is taken', async () => {
    mockQuote.mockResolvedValue(20_000_000n);
    mockTake.mockResolvedValue({ is: 'sent', hash: 'ab' });
    const tree = await open();
    await write(tree, 'kemi');
    expect(text(tree)).toContain('kemi*useveilapp.xyz is free.');
    expect(text(tree)).toContain('Network fee Usually about 0.1 XLM In your wallet 5 USDC');
    expect(byLabel(tree, 'Take it for 2 USDC')).toBeTruthy();
    press(tree, 'names-take');
    await wait(5);
    expect(mockTake).toHaveBeenCalledWith(expect.objectContaining({ network: 'mainnet', account: mockSpending, buyer: money(50_000_000n, 0n).buyers[0], name: 'kemi', years: 1, price: 20_000_000n }), mockDeploy, expect.any(Function));
    expect(byId(tree, 'names-bought')).toBeTruthy();
    await close(tree);
  });

  it('is paid by the spending account when that is the one with enough', async () => {
    mockQuote.mockResolvedValue(50_000_000n);
    mockMoney.mockResolvedValue(money(0n, 200_000_000n));
    mockTake.mockResolvedValue({ is: 'cancelled' });
    const tree = await open();
    await write(tree, 'kemi');
    expect(text(tree)).toContain('In your spending account 20 USDC');
    expect(off(tree)).toBe(false);
    press(tree, 'names-take');
    await wait(5);
    expect(mockTake.mock.calls[0][0].buyer).toMatchObject({ payer: 'spending', address: mockSpending });
    // The passkey was closed: it is as it was.
    expect(byId(tree, 'names-error')).toBeUndefined();
    expect(off(tree)).toBe(false);
    await close(tree);
  });

  it('says how much is where when neither has enough', async () => {
    mockQuote.mockResolvedValue(50_000_000n);
    mockMoney.mockResolvedValue(money(30_000_000n, 40_000_000n));
    const tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(byLabel(tree, 'Not enough USDC')).toBeTruthy();
    expect(text(tree)).toContain('You have 3 in your wallet and 4 in your spending account');
    await close(tree);
  });

  it('says what the first payment of a wallet does, when it is the one that pays', async () => {
    mockQuote.mockResolvedValue(20_000_000n);
    mockMoney.mockResolvedValue(money(50_000_000n, 0n, true));
    let tree = await open();
    await write(tree, 'kemi');
    expect(text(tree)).toContain('Usually about 0.2 XLM, this once');
    expect(text(tree)).toContain('This first payment links your wallet to this app for good.');
    await close(tree);

    mockMoney.mockResolvedValue(money(0n, 50_000_000n, true));
    tree = await open();
    await write(tree, 'kemi');
    expect(text(tree)).toContain('Usually about 0.1 XLM');
    expect(text(tree)).not.toContain('This first payment');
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
    mockTake.mockImplementation(async () => {
      mockSettle.mockResolvedValue({ is: 'not-yet', orderId: 'kemi', hash: 'ab' });
      return { is: 'unknown', hash: 'ab' };
    });
    const tree = await open();
    await write(tree, 'kemi');
    press(tree, 'names-take');
    await wait(5);
    expect(byId(tree, 'names-doubt')).toBeTruthy();
    expect(byId(tree, 'names-take')).toBeUndefined();
    await close(tree);
  });

  it.each([['kemi', true], ['obi', false]])('says what was paid when it is confirmed a little later, and only for the name that was pressed (%s)', async (orderId, pressed) => {
    mockQuote.mockResolvedValue(50_000_000n);
    mockTake.mockImplementation(async () => {
      mockSettle.mockResolvedValue({ is: 'went-through', orderId, hash: 'ab' });
      return { is: 'unknown', hash: 'ab' };
    });
    const tree = await open();
    await write(tree, 'kemi');
    press(tree, 'names-take');
    await wait(5);
    expect(text(tree)).toContain(`${orderId}*useveilapp.xyz instead of 56 letters.`);
    expect(text(tree).includes('You paid 5 USDC For 1 year')).toBe(pressed);
    await close(tree);
  });

  it('says why it was refused, and looks again at the name and the money', async () => {
    mockQuote.mockResolvedValue(20_000_000n);
    mockTake.mockImplementation(async (_order, _deploy, told) => {
      told({ is: 'sending' });
      await new Promise((ok) => setTimeout(ok, 5));
      mockMoney.mockResolvedValue(money(0n, 90_000_000n));
      const ended = { is: 'refused', message: 'This costs 2 USDC, and your wallet has 0.' };
      told(ended);
      return ended;
    });
    const tree = await open();
    await write(tree, 'kemi');
    press(tree, 'names-take');
    expect(byLabel(tree, 'Sending')).toBeTruthy();
    // It is on its way: a second press does nothing.
    press(tree, 'names-take');
    await wait(20);
    expect(mockTake).toHaveBeenCalledTimes(1);
    await wait(400);
    expect(text(tree)).toContain('This costs 2 USDC, and your wallet has 0.');
    expect(text(tree)).toContain('In your spending account 9 USDC');
    expect(off(tree)).toBe(false);
    // It was about that name.
    await write(tree, 'osprey');
    expect(byId(tree, 'names-error')).toBeUndefined();
    await close(tree);
  });

  it('says what was bought, whatever was chosen while it was on its way', async () => {
    mockQuote.mockImplementation(async (_name, years) => 50_000_000n * BigInt(years));
    const ends = underWay();
    const tree = await open();
    await write(tree, 'kestrel');
    press(tree, 'names-take');
    choose(tree, 5);
    await write(tree, 'osprey');
    await ends({ is: 'sent', hash: 'ab' });
    await wait(5);
    expect(text(tree)).toContain('kestrel*useveilapp.xyz instead of 56 letters.');
    expect(text(tree)).toContain('You paid 5 USDC For 1 year');
    expect(text(tree)).not.toMatch(/osprey|5 years/i);
    await close(tree);
  });

  it('says for which name it was refused, and asks again about the one that is typed now', async () => {
    mockQuote.mockResolvedValue(50_000_000n);
    mockState.mockImplementation(async (name) => (name === 'osprey' ? 'taken' : 'available'));
    const ends = underWay();
    const tree = await open();
    await write(tree, 'kestrel');
    press(tree, 'names-take');
    await write(tree, 'osprey');
    await ends({ is: 'refused', message: 'Nobody answered.' });
    await wait(400);
    expect(text(tree)).toContain('kestrel*useveilapp.xyz: Nobody answered.');
    expect(text(tree)).toContain('Somebody holds this name already.');
    expect(off(tree)).toBe(true);
    await close(tree);
  });

  it('closes the button when somebody else was quicker, and says so until something else is chosen', async () => {
    mockQuote.mockResolvedValue(50_000_000n);
    const ends = underWay();
    const tree = await open();
    await write(tree, 'kemi');
    press(tree, 'names-take');
    mockState.mockResolvedValue('taken');
    await ends({ is: 'refused', message: 'Somebody took this name a moment ago.' });
    await wait(400);
    expect(text(tree)).toContain('Somebody took this name a moment ago.');
    expect(text(tree)).toContain('Somebody holds this name already.');
    expect(off(tree)).toBe(true);
    choose(tree, 3);
    expect(byId(tree, 'names-error')).toBeUndefined();
    await close(tree);
  });

  it('reads the money again when the passkey was closed: the wallet can have been made by then', async () => {
    mockQuote.mockResolvedValue(20_000_000n);
    mockMoney.mockResolvedValue(money(50_000_000n, 0n, true));
    const ends = underWay();
    const tree = await open();
    await write(tree, 'kemi');
    press(tree, 'names-take');
    mockMoney.mockResolvedValue(money(50_000_000n, 0n));
    await ends({ is: 'cancelled', message: '' });
    await wait(5);
    expect(text(tree)).toContain('Usually about 0.1 XLM');
    expect(text(tree)).not.toContain('This first payment');
    expect(off(tree)).toBe(false);
    await close(tree);
  });

  it('sees money that came in while the app was away', async () => {
    const heard: ((state: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, hear: (state: string) => void) => {
      heard.push(hear);
      return { remove: () => undefined };
    }) as never);
    mockQuote.mockResolvedValue(50_000_000n);
    mockMoney.mockResolvedValue(money(0n, 0n));
    const tree = await open();
    await write(tree, 'kemi');
    expect(byLabel(tree, 'Not enough USDC')).toBeTruthy();
    mockMoney.mockResolvedValue(money(0n, 60_000_000n));
    act(() => heard.forEach((hear) => hear('active')));
    await wait(5);
    expect(byLabel(tree, 'Take it for 5 USDC')).toBeTruthy();
    expect(off(tree)).toBe(false);
    await close(tree);
    jest.restoreAllMocks();
  });

  it('says why when the money could not be read', async () => {
    mockQuote.mockResolvedValue(50_000_000n);
    mockMoney.mockRejectedValue(new Error('No answer in time.'));
    const tree = await open();
    await write(tree, 'kemi');
    expect(text(tree)).toContain('No answer in time.');
    expect(byLabel(tree, 'Reading your balance')).toBeUndefined();
    expect(off(tree)).toBe(true);
    await close(tree);
  });

  it('says so when nobody answers whether the name is free', async () => {
    mockState.mockReturnValue(new Promise(() => undefined));
    const tree = await open();
    await write(tree, 'kemi', 500);
    expect(text(tree)).toContain('Veil could not ask whether it is free.');
    expect(byLabel(tree, 'Looking it up')).toBeUndefined();
    expect(off(tree)).toBe(true);
    await close(tree);
  });

  it('says where money can be moved that only the website can move', async () => {
    mockQuote.mockResolvedValue(50_000_000n);
    mockMoney.mockResolvedValue({ ...money(0n, 0n), buyers: [money(0n, 0n).buyers[1]], onWebsite: 200_000_000n });
    const tree = await open();
    await write(tree, 'kemi');
    expect(text(tree)).toContain('The 20 USDC in your wallet can only be moved on the website.');
    await close(tree);
  });

  it('does not offer a name that Veil keeps back', async () => {
    mockQuote.mockResolvedValue(50_000_000n);
    mockState.mockResolvedValue('reserved');
    const tree = await open();
    await write(tree, 'support');
    expect(text(tree)).toContain('Veil keeps this name back, so nobody can take it.');
    expect(byLabel(tree, 'It cannot be taken')).toBeTruthy();
    expect(off(tree)).toBe(true);
    await close(tree);
  });

  it('says what happens at its end, and promises nothing that has no button', async () => {
    const tree = await open();
    expect(text(tree)).toContain('A name is rented. When its time is over, it no longer leads to you.');
    expect(text(tree)).not.toMatch(/renew/i);
    await close(tree);
  });

  it('says which name did not go through after all, and offers it again', async () => {
    mockSettle.mockResolvedValueOnce({ is: 'not-yet', orderId: 'kemi', hash: 'ab' }).mockResolvedValue({ is: 'did-not', orderId: 'kemi', hash: 'ab' });
    const tree = await open();
    expect(byId(tree, 'names-doubt')).toBeUndefined();
    expect(text(tree)).toContain('kemi*useveilapp.xyz: It did not go through, so you did not pay for it. You can take it again.');
    await close(tree);
  });

  it('cannot be pressed without a price, without enough, or when nobody knows whether it is free', async () => {
    let tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(byId(tree, 'names-price')).toBeUndefined();
    await close(tree);

    mockQuote.mockResolvedValue(20_000_000n);
    mockMoney.mockReturnValue(new Promise(() => {}));
    tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(byLabel(tree, 'Reading your balance')).toBeTruthy();
    await close(tree);

    mockMoney.mockResolvedValue(null);
    tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(text(tree)).toContain('This phone has no spending account, so nothing can be paid from here.');
    await close(tree);

    mockMoney.mockResolvedValue(money(50_000_000n, 0n));
    mockState.mockResolvedValue('unknown');
    tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(true);
    expect(text(tree)).toContain('That does not mean that it is.');
    await close(tree);
  });

  it('cannot be pressed for another name or another time than the price on the button is for', async () => {
    mockQuote.mockImplementation(async (_name, years) => 20_000_000n * BigInt(years));
    const tree = await open();
    await write(tree, 'kemi');
    expect(off(tree)).toBe(false);
    choose(tree, 2);
    expect(off(tree)).toBe(true);
    await wait(400);
    expect(byLabel(tree, 'Take it for 4 USDC')).toBeTruthy();
    await write(tree, 'kemia', 0);
    expect(off(tree)).toBe(true);
    await close(tree);
  });

  it('has no form where there is no registry', async () => {
    mockRegistry = null;
    const tree = await open();
    expect(byId(tree, 'names-real-money')).toBeTruthy();
    expect(byId(tree, 'names-field')).toBeUndefined();
    expect(mockMoney).not.toHaveBeenCalled();
    await close(tree);
  });
});
