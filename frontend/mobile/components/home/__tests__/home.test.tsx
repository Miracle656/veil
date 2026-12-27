import { act, byId, byLabel, draw, press, SMALL, PHONE, wordsOf } from '../../kit/testing';

import { BackHandler } from 'react-native';
import { State } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { getWalletMode, setWalletMode } from '../../../lib/walletMode';
import { Home } from '../Home';
import { homeBar } from '../paint';

let mockParams: Record<string, string | undefined> = {};
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { push: (to: unknown) => mockPush(to), navigate: jest.fn(), back: jest.fn(), canGoBack: () => false, replace: jest.fn(), setParams: jest.fn() };
  return {
    useRouter: () => router,
    useFocusEffect: (effect: () => void) => useEffect(() => effect(), [effect]),
    useLocalSearchParams: () => mockParams,
    usePathname: () => '/dashboard',
  };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
let mockNetwork = 'testnet';
jest.mock('../../../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: mockNetwork }) }));
jest.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../../../hooks/useReverseName', () => ({ useReverseName: () => ({ name: null, loading: false }) }));
jest.mock('../../../lib/feePayerSource', () => ({ getFeePayerInfo: async () => null }));
jest.mock('../../../lib/walletStore', () => ({ getWalletAddress: async () => null }));
jest.mock('../../activity/useNames', () => ({ useNames: () => jest.requireActual('../../../lib/activityWords').NO_NAMES }));
const mockShares = jest.fn();
jest.mock('../Shares', () => ({
  Shares: (given: object) => {
    mockShares(given);
    return null;
  },
}));
jest.mock('../tools', () => {
  const { Head, Screen, Words } = jest.requireActual('../../kit');
  const tool = (id: string, name: string, on: string, line: string) => ({ id, name, on, line, feature: id, screen: () => <Screen on={on} head={<Head title={name} />}><Words>{`Inside ${name}`}</Words></Screen> });
  return { TOOLS: [tool('perps', 'Perps', 'gold', 'Gain or lose as a price moves'), tool('yield', 'Yield', 'teal', 'Lend dollars, earn interest')] };
});
let mockFacts: { tools: Record<string, string>; toUse: string | null };
const mockAway = jest.fn();
jest.mock('../useFacts', () => ({
  useFacts: (on: boolean, _hidden: boolean, away: boolean) => {
    mockAway(on, away);
    return mockFacts;
  },
}));
const mockRefresh = jest.fn(async () => undefined);
let mockHome: Record<string, unknown>;
jest.mock('../useHome', () => ({ useHome: () => ({ refresh: mockRefresh, again: mockRefresh, slow: false, networkName: mockNetwork, ...mockHome }) }));

const row = (id: string, more: object = {}) => ({ id, type: 'received', amount: '5', asset: 'XLM', counterparty: 'someone', timestamp: Date.now() / 1000, ...more });
const READ = {
  address: 'C',
  pooled: { S: 5n },
  total: { text: '9,985', unit: 'XLM' },
  assets: [
    { key: 'XLM', code: 'XLM', name: 'Stellar Lumens', about: '1 XLM is $0.12', sum: '9,985' },
    { key: 'USDC:G', code: 'USDC', name: 'USD Coin', about: 'Test dollars', sum: '25.00' },
  ],
  at: Date.now(),
  trouble: null,
  activity: { rows: ['1', '2', '3', '4'].map((id) => row(id)), settled: true, trouble: null, read: jest.fn() },
};

let backs: (() => boolean)[] = [];
const back = () => {
  let taken = false;
  act(() => {
    taken = [...backs].reverse().some((f) => f());
  });
  return taken;
};
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => new Promise((ok) => setTimeout(ok, 15)));
};

beforeEach(async () => {
  jest.clearAllMocks();
  mockParams = {};
  mockNetwork = 'testnet';
  mockHome = READ;
  mockFacts = { tools: { perps: 'Up to 10x', yield: '4.00 USDC lent out' }, toUse: '10.00 USDC to use' };
  await act(async () => setWalletMode('basic'));
  backs = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation(((_: string, f: () => boolean) => {
    backs.push(f);
    return { remove: () => (backs = backs.filter((g) => g !== f)) };
  }) as never);
});

describe('Basic', () => {
  it('draws the picture of a coin only beside that coin', async () => {
    const strange = { key: 'USDC:X', code: 'USDC', name: 'Unknown token', about: 'Not verified by Veil, so not in the total', sum: '1,000.00', unknown: true };
    mockHome = { ...READ, assets: [...READ.assets, strange] };
    const tree = draw(<Home />, SMALL);
    await settle();
    expect(tree.root.findAll((node) => (node.type as { name?: string }).name === 'Coin' && node.props.code === 'USDC')).toHaveLength(1);
    expect(byLabel(tree, 'Unknown token. 1,000.00. Not verified by Veil, so not in the total')).toBeDefined();
    act(() => tree.unmount());
  });

  it.each([PHONE, SMALL])('has the figure, what it is, the assets with their price and the last three of Activity', async (phone) => {
    const tree = draw(<Home />, phone);
    await settle();
    const words = wordsOf(tree);
    for (const said of ['Test money, no value', '9,985', 'Stellar Lumens', '1 XLM is $0.12', 'USD Coin', '25.00', 'Assets', 'Activity']) expect(words).toContain(said);
    expect(words.filter((word) => word === '+5')).toHaveLength(3);
    expect(mockShares).toHaveBeenLastCalledWith({ address: 'C', pooled: { S: 5n }, hidden: false });
    // One stop for TalkBack: the sum, and that it is worth nothing.
    expect(byLabel(tree, '9,985 XLM. Test money, no value')).toBeDefined();
    act(() => tree.unmount());
  });

  it('lets the eye be pressed: it lies over the figure, which is wider than the card', async () => {
    const tree = draw(<Home />);
    await settle();
    const order = tree.root.findAll((node) => typeof node.type === 'string' && ['home-sum', 'home-eye'].includes(node.props.testID as string)).map((node) => node.props.testID);
    expect(order).toEqual(['home-sum', 'home-eye']);
    act(() => tree.unmount());
  });

  it('leads to Send, Receive, Settings and an asset', async () => {
    const tree = draw(<Home />);
    await settle();
    press(tree, 'dashboard-send');
    press(tree, 'dashboard-receive');
    press(tree, 'home-settings');
    press(tree, 'asset-USDC');
    expect(mockPush.mock.calls.map(([to]) => to)).toEqual(['/send', '/receive', '/settings', '/token/USDC%3AG']);
    act(() => tree.unmount());
  });

  it('closes the eye over every sum, and opens it again', async () => {
    const tree = draw(<Home />);
    await settle();
    press(tree, 'home-eye');
    await settle();
    expect(wordsOf(tree).join(' ')).not.toMatch(/9,985|25\.00|\+5/);
    expect(wordsOf(tree)).toContain('••••');
    expect(byLabel(tree, 'The balance is hidden. Test money, no value')).toBeDefined();
    press(tree, 'home-eye');
    await settle();
    expect(wordsOf(tree)).toContain('9,985');
    act(() => tree.unmount());
  });

  it('shows no figure before one was read, and says it when it cannot be read', async () => {
    const nothing = { address: 'C', total: null, assets: null, at: 0, trouble: null, activity: { rows: [], settled: false, trouble: null } };
    mockHome = nothing;
    const tree = draw(<Home />);
    await settle();
    expect(byId(tree, 'home-total')).toBeUndefined();
    expect(byId(tree, 'home-reading')).toBeDefined();
    mockHome = { ...nothing, trouble: 'Stellar did not answer just now.', activity: { rows: [], settled: true, trouble: 'Stellar did not answer just now.' } };
    tree.again(<Home />);
    expect(wordsOf(tree)).toContain('Not read just now');
    // Not read is not "nothing".
    expect(wordsOf(tree)).not.toContain('Nothing here yet.');
    press(tree, 'home-again');
    expect(mockRefresh).toHaveBeenCalled();
    act(() => tree.unmount());
  });

  it('keeps the last figure when a later reading fails, with the time it is from', async () => {
    mockHome = { ...READ, trouble: 'Stellar did not answer just now.' };
    const tree = draw(<Home />);
    await settle();
    expect(wordsOf(tree)).toContain('9,985');
    expect(wordsOf(tree).join(' ')).toMatch(/Not updated since \d+:\d\d [AP]M/);
    act(() => tree.unmount());
  });

  it('says of real money that it is the whole of it, only when all of it has a price', async () => {
    mockNetwork = 'mainnet';
    mockHome = { ...READ, total: { text: '$1,204.50', unit: '' } };
    const tree = draw(<Home />);
    await settle();
    expect(wordsOf(tree)).toContain('Total balance');
    expect(wordsOf(tree).join(' ')).not.toContain('Test money');
    mockHome = { ...READ, total: { text: '9,985', unit: 'XLM' } };
    tree.again(<Home />);
    expect(wordsOf(tree)).toContain('XLM in this wallet');
    act(() => tree.unmount());
  });
});

describe('the switch', () => {
  it('goes to DeFi, keeps it for next time, and Android’s back still closes the app', async () => {
    const tree = draw(<Home />);
    await settle();
    press(tree, 'mode-DeFi');
    await settle();
    expect(getWalletMode()).toBe('defi');
    expect(await AsyncStorage.getItem('veil_wallet_mode')).toBe('defi');
    expect(byId(tree, 'mode-DeFi')!.props.accessibilityState).toMatchObject({ selected: true });
    expect(wordsOf(tree)).toContain('10.00 USDC to use');
    expect([homeBar.gold.value, homeBar.ink.value]).toEqual([1, 1]);
    expect(back()).toBe(false);
    press(tree, 'mode-Basic');
    await settle();
    expect(getWalletMode()).toBe('basic');
    act(() => tree.unmount());
  });

  it('hears a finger, and a finger while it moves only once', async () => {
    const tree = draw(<Home />);
    await settle();
    const tap = async (x: number) => {
      await act(async () => {
        fireGestureHandler(getByGestureTestId('mode-tap'), [
          { state: State.BEGAN, x },
          { state: State.ACTIVE, x },
          { state: State.END, x },
        ]);
      });
      await settle();
    };
    await tap(110);
    expect(getWalletMode()).toBe('defi');
    // The same finger is heard by the word under it as well: that counts for nothing.
    press(tree, 'mode-Basic');
    await settle();
    expect(getWalletMode()).toBe('defi');
    await tap(110);
    expect(getWalletMode()).toBe('defi');
    await tap(30);
    expect(getWalletMode()).toBe('basic');
    act(() => tree.unmount());
  });

  it('reads what is yours in the tools only in DeFi, and not while a card is out', async () => {
    const tree = draw(<Home />);
    await settle();
    expect(mockAway.mock.calls.every(([on]) => on === false)).toBe(true);
    press(tree, 'mode-DeFi');
    await settle();
    expect(mockAway).toHaveBeenLastCalledWith(true, false);
    const strip = byLabel(tree, 'Yield. Lend dollars, earn interest. 4.00 USDC lent out.')!;
    act(() => strip.props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } }));
    await settle();
    expect(wordsOf(tree)).toContain('Inside Yield');
    expect(mockAway).toHaveBeenLastCalledWith(true, true);
    // Back: the card first, and only then the app.
    expect(back()).toBe(true);
    await settle();
    expect(wordsOf(tree)).not.toContain('Inside Yield');
    expect(back()).toBe(false);
    act(() => tree.unmount());
  });

  it('opens on DeFi when that is how it was left', async () => {
    await setWalletMode('defi');
    const tree = draw(<Home />);
    await settle();
    expect(byId(tree, 'mode-DeFi')!.props.accessibilityState).toMatchObject({ selected: true });
    act(() => tree.unmount());
  });

  it('moves by itself when something else changes the mode, as "What’s new" does', async () => {
    const tree = draw(<Home />);
    await settle();
    expect(homeBar.gold.value).toBe(0);
    await act(async () => setWalletMode('defi'));
    await settle();
    expect(homeBar.gold.value).toBe(1);
    expect(byId(tree, 'mode-DeFi')!.props.accessibilityState).toMatchObject({ selected: true });
    act(() => tree.unmount());
  });

  it('a link to a tool opens DeFi with its card out', async () => {
    mockParams = { tool: 'yield' };
    const tree = draw(<Home />);
    await settle();
    expect(getWalletMode()).toBe('defi');
    expect(wordsOf(tree)).toContain('Inside Yield');
    act(() => tree.unmount());
  });

  it('says nothing on a strip whose tool did not answer', async () => {
    await setWalletMode('defi');
    mockFacts = { tools: { perps: 'Up to 10x' }, toUse: null };
    const tree = draw(<Home />);
    await settle();
    expect(byLabel(tree, 'Yield. Lend dollars, earn interest.')).toBeDefined();
    expect(byId(tree, 'to-use')).toBeUndefined();
    act(() => tree.unmount());
  });
});
