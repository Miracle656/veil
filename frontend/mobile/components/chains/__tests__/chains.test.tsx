import { act, byId, draw, press, SMALL, wordsOf, type Tree } from '../../kit/testing';

let mockNetwork = 'testnet';
let mockPasted = '';
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return { useRouter: () => ({ back: jest.fn(), canGoBack: () => true, replace: jest.fn() }), useFocusEffect: (effect: () => void) => useEffect(() => effect(), [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true), getStringAsync: async () => mockPasted }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../../../services/OnNetwork', () => ({ OnNetwork: ({ children }: { children: (n: string) => unknown }) => children(mockNetwork) }));
const mockRead = jest.fn();
const mockBring = jest.fn();
const mockForget = jest.fn(async (_hash: string) => undefined);
const mockTurnOn = jest.fn();
jest.mock('../../../services/crossChain', () => ({
  ...jest.requireActual('../../../services/crossChain'),
  readRoutes: () => mockRead(),
  bringIn: (...args: unknown[]) => mockBring(...args),
  forgetTransfer: (hash: string) => mockForget(hash),
  turnUsdcOn: (...args: unknown[]) => mockTurnOn(...args),
}));

import { ofOneUsdc, transactionIn, type Bringing, type Route } from '../../../services/crossChain';
import { sourceChains } from '../../../shared/lib/cctpChains';
import { forgetReads } from '../../../services/lastRead';
import { OtherChains } from '../OtherChains';

const HASH = `0x${'7349296e'.repeat(8)}`;
const ME = 'GA4DQQI3PKY6EDNRSD7BEF7WOIQ5KBCXA62N4V5YANCKCGSWK5PIJCQE';
const routes: Route[] = sourceChains('testnet').map((chain) => ({ chain, fastFeeBps: chain.fast ? 1.3 : null }));
const now = (over: object = {}) => ({ routes, why: null, lands: { address: ME, kind: 'spending' }, unfinished: [], ...over });
const arrived = (over: object = {}) => ({ is: 'arrived', now: true, usdc: '15.000001', to: ME, mine: true, hash: 'ab', link: 'https://x', ...over });

let tree: Tree | null = null;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 5)));
};
const show = async (phone?: typeof SMALL) => {
  tree = draw(<OtherChains />, phone);
  await settle();
};
const does = async (name: string) => {
  press(tree!, name);
  await settle();
};
const words = () => wordsOf(tree!).join(' | ');
const type = (text: string) => act(() => tree!.root.findAll((n) => n.props.testID === 'transaction' && typeof n.props.onChangeText === 'function').pop()!.props.onChangeText(text));
/** A transfer whose steps the test gives, one by one. */
function onItsWay() {
  let told!: (how: Bringing) => void;
  let end!: (how: Bringing) => void;
  let stop!: AbortSignal;
  mockBring.mockImplementation((_transfer, tell, signal) => {
    [told, stop] = [tell, signal];
    return new Promise((ok) => {
      end = ok;
      signal.addEventListener('abort', () => {
        tell({ is: 'left' });
        ok({ is: 'left' });
      });
    });
  });
  const step = (how: Bringing) => act(async () => told(how));
  return { step, end: (how: Bringing) => act(async () => { told(how); end(how); }), stopped: () => stop.aborted };
}

beforeEach(() => {
  forgetReads();
  mockNetwork = 'testnet';
  mockPasted = '';
  for (const mock of [mockRead, mockBring, mockForget, mockTurnOn]) mock.mockReset();
  mockForget.mockResolvedValue(undefined);
  mockRead.mockResolvedValue(now());
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
});

it('what it takes, for whichever chain takes most', () => {
  expect(ofOneUsdc(routes)).toEqual({ fee: '0.000131', get: '0.999869' });
  expect(ofOneUsdc([...routes, { chain: routes[0].chain, fastFeeBps: 11 }])).toEqual({ fee: '0.001101', get: '0.998899' });
  expect(ofOneUsdc([{ chain: routes[0].chain, fastFeeBps: null }])).toBeNull();
});

it('finds the transaction in a link, and the chain it is on', () => {
  expect(transactionIn(` ${HASH}\n`, routes)).toEqual({ hash: HASH, domain: null });
  expect(transactionIn(`https://sepolia.arbiscan.io/tx/${HASH}`, routes)).toEqual({ hash: HASH, domain: routes.find(({ chain }) => chain.name === 'Arbitrum Sepolia')!.chain.domain });
  expect(transactionIn(`${HASH}ab`, routes)).toBeNull();
  expect(transactionIn('0x123', routes)).toBeNull();
});

it('says where to begin and what it takes, and nothing of it before it was read', async () => {
  mockRead.mockReturnValueOnce(new Promise(() => {}));
  tree = draw(<OtherChains />, SMALL);
  expect(words()).not.toContain('0.99');
  expect(byId(tree, 'sent-already')!.props.accessibilityState.disabled).toBe(true);
  act(() => tree!.unmount());
  await show();
  expect(words()).toContain('From | Base, Ethereum, 7 more | For 1 USDC you get | 0.999869 or more | Time | Usually under a minute');
  await does('copy-site');
  expect(words()).toContain('The address is copied.');
});

it('finds one that was sent, says what it waits for, and shows it when it is here', async () => {
  const way = onItsWay();
  await show();
  await does('sent-already');
  expect(byId(tree!, 'find')!.props.accessibilityState.disabled).toBe(true);
  type('hello');
  expect(words()).toContain('That is not a transaction.');
  mockPasted = `https://sepolia.arbiscan.io/tx/${HASH}`;
  await does('paste');
  expect(byId(tree!, 'sent-from')!.props.accessibilityLabel).toContain('Arbitrum Sepolia');
  await does('find');
  expect(mockBring.mock.calls[0][0]).toEqual({ domain: 3, hash: HASH });
  await way.step({ is: 'asking' });
  expect(words()).toContain('Looking for it');
  await way.step({ is: 'waiting', detail: 'Circle has not attested it yet.' });
  await settle();
  // The sheet is gone; it stands on the screen now, and can be stopped there.
  expect(byId(tree!, 'which-sheet')).toBeUndefined();
  expect(words()).toContain('From Arbitrum Sepolia');
  expect(words()).toContain('Circle has not attested it yet. | Stop');
  await way.end(arrived() as Bringing);
  await settle();
  expect(words()).toContain('It is here | 15.000001 | USDC | It is in your spending account, ready to use.');
  expect(byId(tree!, 'on-its-way')).toBeUndefined();
});

it('one that never comes is stopped, looked for again, or taken off the list', async () => {
  const way = onItsWay();
  mockRead.mockResolvedValue(now({ unfinished: [{ domain: 6, hash: HASH }] }));
  await show();
  // Remembered from another day.
  expect(words()).toContain('From Base Sepolia');
  expect(words()).toContain('Not here yet, when Veil last looked. | Look again | Take it off');
  await does('look-again');
  await way.step({ is: 'waiting', detail: 'Circle has not seen this Base Sepolia transaction yet.' });
  await does('stop');
  expect(way.stopped()).toBe(true);
  expect(words()).toContain('Veil stopped looking. It is not lost');
  mockRead.mockResolvedValue(now());
  await does('put-away');
  expect(mockForget).toHaveBeenCalledWith(HASH);
  expect(byId(tree!, 'on-its-way')).toBeUndefined();
});

it('one for somebody else is never said to be here', async () => {
  mockBring.mockImplementation(async (_t, told) => {
    const end = arrived({ mine: false, now: false, link: null, to: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBZZZZ' });
    told(end);
    return end;
  });
  await show();
  await does('sent-already');
  type(HASH);
  await does('find');
  expect(words()).toContain('It arrived elsewhere');
  expect(words()).toContain('It went to GBBB…ZZZZ, which is not this wallet. Nothing came in here.');
});

it('a no is told from no answer, and both can be tried again', async () => {
  await show();
  await does('sent-already');
  type(HASH);
  for (const [is, message] of [['unknown', 'Veil is busy.'], ['refused', 'This transfer is not for Stellar.']]) {
    mockBring.mockImplementation(async (_t, told) => {
      const end = { is, message, again: null };
      told(end);
      return end;
    });
    await does('find');
    expect(words()).toContain(message);
    expect(byId(tree!, 'find')!.props.accessibilityState.disabled).toBe(false);
  }
});

it('offers to turn USDC on when the spending account cannot take it', async () => {
  mockRead.mockResolvedValueOnce(now({ lands: { address: 'CWALLET', kind: 'wallet', needs: 'usdc-off' } }));
  mockTurnOn.mockResolvedValue({ is: 'sent', hash: null, link: null, network: 'testnet', value: undefined });
  await show();
  expect(words()).toContain('Your spending account cannot hold USDC yet.');
  await does('turn-on');
  expect(mockTurnOn).toHaveBeenCalledTimes(1);
  expect(byId(tree!, 'lands-needs')).toBeUndefined();
});

it('with real money it says that it is closed, and reads nothing', async () => {
  mockNetwork = 'mainnet';
  await show();
  expect(words()).toContain('works in the app on testnet only for now');
  expect(byId(tree!, 'sent-already')).toBeUndefined();
  expect(mockRead).not.toHaveBeenCalled();
});

it('stops asking when the screen is gone', async () => {
  const way = onItsWay();
  mockRead.mockResolvedValue(now({ unfinished: [{ domain: 6, hash: HASH }] }));
  await show();
  await does('look-again');
  act(() => tree!.unmount());
  expect(way.stopped()).toBe(true);
});
