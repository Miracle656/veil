/**
 * The start of the app, with the real router: what opens first, what waits for
 * the phone's lock, and where the person ends up afterwards. The screens are
 * stand-ins; the gate, the lock, the entry route, the link handling and the
 * notification handling are the app's own.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AppState, Text } from 'react-native';
import { Stack } from 'expo-router';
import { inMemoryContext } from 'expo-router/build/testing-library/context-stubs';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';

import Entry from '../app/index';
import LockScreen from '../app/lock';
import { redirectSystemPath } from '../app/+native-intent';
import { ConnectivityGate } from '../components/ConnectivityGate';
import { StartGate } from '../components/StartGate';
import { useInactivityLock } from '../hooks/useInactivityLock';
import { useNotifications } from '../hooks/useNotifications';
import { coverOff } from '../lib/cover';
import { BACKGROUND_GRACE_MS } from '../lib/lockReturn';
import { getNetworkName, setNetwork } from '../lib/network';
import { clearPendingRoute } from '../lib/pendingRoute';
import { TOLD_NO_PHONE_LOCK_KEY } from '../lib/startLock';
import { hasSeenWhatsNew, resetWhatsNewForTests } from '../lib/whatsNew';

let mockWallets: Record<string, string> = {};
let mockStoreFails = false;
let mockStoreWaits: Promise<void> | null = null;
let mockLevel = 1;
let mockAnswers: ((result: { success: boolean; error?: string }) => void)[] = [];
let mockInitialUrl: string | null = null;
let mockClaimRoute: string | null = null;
let mockLastTap: unknown = null;
let mockUrlListener: ((event: { url: string }) => void) | null = null;
let mockOnline = true;
const mockAhead = jest.fn();

jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => {
    await mockStoreWaits;
    if (mockStoreFails) throw new Error('keystore');
    return mockWallets[key] ?? null;
  },
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  getEnrolledLevelAsync: async () => mockLevel,
  authenticateAsync: () => new Promise((resolve) => mockAnswers.push(resolve)),
  cancelAuthenticate: async () => undefined,
}));
jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (path: string) => `veil://${path.replace(/^\//, '')}`,
  getLinkingURL: () => mockInitialUrl,
  addEventListener: (_type: string, listener: (event: { url: string }) => void) => {
    mockUrlListener = listener;
    return { remove: () => undefined };
  },
}));
jest.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: async () => mockLastTap,
  addNotificationResponseReceivedListener: () => ({ remove: () => undefined }),
}));
jest.mock('../lib/activityFeed', () => ({ subscribeActivityFeed: () => () => undefined }));
jest.mock('../lib/notifiedMovements', () => ({
  loadNotifiedMovements: async () => true,
  notifiedMovements: () => new Set<string>(),
  saveNotifiedMovements: async () => undefined,
}));
jest.mock('../lib/claimFlow', () => ({ getPendingClaimResumeRoute: async () => mockClaimRoute }));
jest.mock('../lib/connectivity', () => ({ useConnectivity: () => ({ isOnline: mockOnline }) }));
jest.mock('../lib/walletStore', () => {
  const secure = jest.requireActual('../lib/storage');
  return {
    getWalletAddress: () => secure.getSecureItem(jest.requireActual('../lib/network').getNetworkName() === 'mainnet' ? 'invisible_wallet_address_mainnet' : 'invisible_wallet_address'),
    getPasskeyId: async () => 'id',
    getSignerSecret: async () => null,
    hasStoredWallet: async () =>
      (await secure.hasSecureItem('invisible_wallet_address')) ||
      (await secure.hasSecureItem('invisible_wallet_address_mainnet')),
  };
});

type Tree = { toJSON: () => unknown; unmount: () => void; root: Node };
type Node = { props: Record<string, any>; findAll: (match: (node: Node) => boolean) => Node[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (element: unknown) => Tree;
};

/** Every screen that was drawn, in order, also for a single frame. */
let drawn: string[] = [];
let tree: Tree;

function screen(name: string) {
  return function Screen() {
    if (drawn[drawn.length - 1] !== name) drawn.push(name);
    return <Text>{name}</Text>;
  };
}

function Gates() {
  useInactivityLock();
  useNotifications();
  return null;
}

function Layout() {
  return (
    <StartGate whileLocked={mockAhead}>
      <ConnectivityGate />
      <Gates />
      <Stack />
    </StartGate>
  );
}

const APP = inMemoryContext({
  _layout: Layout,
  index: Entry,
  lock: LockScreen,
  welcome: screen('welcome'),
  dashboard: screen('home'),
  transactions: screen('transactions'),
  claim: screen('claim'),
  send: screen('send'),
  offline: screen('offline'),
  '+native-intent': { redirectSystemPath },
} as never);

const settle = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function openApp(): Promise<void> {
  await act(async () => {
    tree = create(<ExpoRoot context={APP as never} />);
    await settle();
  });
}

async function answerLock(success: boolean): Promise<void> {
  await act(async () => {
    mockAnswers.shift()!({ success, error: success ? undefined : 'user_cancel' });
    await settle();
  });
}

async function press(testID: string): Promise<void> {
  const target = tree.root.findAll(
    (node) => node.props.testID === testID && typeof node.props.onPress === 'function',
  )[0];
  await act(async () => {
    target.props.onPress();
    await settle();
  });
}

const shows = (text: string) => JSON.stringify(tree.toJSON()).includes(text);

const CLAIM = '0000000012345678';
const LOCKED = 'Your money is covered';

beforeEach(async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  mockWallets = { invisible_wallet_address: 'a wallet' };
  mockStoreFails = false;
  mockStoreWaits = null;
  mockLevel = 1;
  mockAnswers = [];
  mockInitialUrl = null;
  mockClaimRoute = null;
  mockLastTap = null;
  mockOnline = true;
  drawn = [];
  clearPendingRoute();
  coverOff();
  resetWhatsNewForTests();
  await AsyncStorage.clear();
});

afterEach(async () => {
  await act(async () => tree.unmount());
  jest.restoreAllMocks();
});

it('asks for the lock before it draws anything, and then opens Home', async () => {
  await openApp();
  expect(shows(LOCKED)).toBe(true);
  expect(drawn).toEqual([]);
  // The one thing that may happen behind it: the balance is read, for when it goes up.
  expect(mockAhead).toHaveBeenCalledTimes(1);

  await answerLock(true);
  expect(drawn).toEqual(['home']);
  expect(await hasSeenWhatsNew()).toBe(false);
});

it('tells the idle lock about every touch, and takes none', () => {
  const layout = readFileSync(join(__dirname, '..', 'app', '_layout.tsx'), 'utf8');
  expect(layout).toContain('onStartShouldSetResponderCapture={seeTouch}');
  expect(layout).toMatch(/function seeTouch\(\): boolean \{\s*noteTouch\(\);\s*return false;/);
});

it('puts the whole app behind the gate', () => {
  const layout = readFileSync(join(__dirname, '..', 'app', '_layout.tsx'), 'utf8');
  const inside = layout.slice(layout.indexOf('<StartGate '), layout.indexOf('</StartGate>'));
  for (const part of [
    '<ConnectivityProvider>',
    '<WalletProvider>',
    '<OutboxReplayGate',
    '<InactivityLockGate',
    '<NotificationGate',
    '<Stack\n',
    '<WalletConnectApprovalModal',
  ]) {
    expect([part, inside.includes(part)]).toEqual([part, true]);
  }
});

it('stays locked when the lock is not answered, and asks again on the button', async () => {
  await openApp();
  await answerLock(false);
  expect(shows(LOCKED)).toBe(true);
  expect(drawn).toEqual([]);

  await press('lock-unlock-button');
  await answerLock(true);
  expect(drawn).toEqual(['home']);
});

it.each([
  ['a payment link', 'veil://send?to=GABC&amount=5', 'send'],
  ['a claim link', `https://app.useveilapp.xyz/claim/${CLAIM}#s=x`, 'claim'],
])('keeps %s behind the lock and then goes to it', async (_name, url, target) => {
  mockInitialUrl = url;
  await openApp();
  expect(shows(LOCKED)).toBe(true);
  expect(drawn).toEqual([]);

  await answerLock(true);
  expect(drawn).toEqual([target]);
});

it('keeps a tapped notification behind the lock and then opens its payment', async () => {
  mockLastTap = {
    notification: {
      request: {
        identifier: 'n-1',
        content: { data: { route: '/transactions', eventType: 'received', eventId: 'op-1' } },
      },
    },
  };
  await openApp();
  expect(drawn).toEqual([]);

  await answerLock(true);
  expect(drawn[drawn.length - 1]).toBe('transactions');
});

it('keeps an interrupted claim behind the lock and then goes on with it', async () => {
  mockClaimRoute = `/claim?id=${CLAIM}`;
  await openApp();
  expect(drawn).toEqual([]);

  await answerLock(true);
  expect(drawn).toEqual(['claim']);
});

it('sets a link aside that arrives while the lock is up, and goes there after it', async () => {
  await openApp();
  await act(async () => {
    mockUrlListener!({ url: 'veil://send?to=GABC' });
    await settle();
  });
  expect(shows(LOCKED)).toBe(true);
  expect(drawn).toEqual([]);

  await answerLock(true);
  expect(drawn[drawn.length - 1]).toBe('send');
});

it('sets a link aside that arrives before the app knows whether to lock', async () => {
  let look: () => void = () => undefined;
  mockStoreWaits = new Promise((resolve) => (look = resolve));
  await openApp();
  expect(redirectSystemPath({ path: 'veil://send', initial: false })).toBe('');
  await act(async () => {
    look();
    await settle();
  });
  expect(shows(LOCKED)).toBe(true);
  await answerLock(true);
  expect(drawn[drawn.length - 1]).toBe('send');
});

it('counts a wallet on the other network', async () => {
  mockWallets = { invisible_wallet_address_mainnet: 'a wallet' };
  await openApp();
  expect(shows(LOCKED)).toBe(true);
  expect(drawn).toEqual([]);
});

it('opens the only wallet there is when the other money was chosen, and not Welcome', async () => {
  mockWallets = { invisible_wallet_address_mainnet: 'a wallet', invisible_wallet_key_id_mainnet: 'id' };
  await openApp();
  await answerLock(true);
  expect(drawn).toEqual(['home']);
  expect(getNetworkName()).toBe('mainnet');
  await setNetwork('testnet');
});

it('locks when the wallet cannot be looked for', async () => {
  mockStoreFails = true;
  await openApp();
  await act(async () => settle(900));
  expect(shows(LOCKED)).toBe(true);
  expect(drawn).toEqual([]);
});

it('asks nothing of somebody without a wallet', async () => {
  mockWallets = {};
  mockAhead.mockClear();
  await openApp();
  expect(mockAhead).not.toHaveBeenCalled();
  expect(mockAnswers).toHaveLength(0);
  expect(drawn).toEqual(['welcome']);
  // What's new is how they are shown around, once they have a wallet.
  expect(await hasSeenWhatsNew()).toBe(false);
});

it('tells somebody whose phone has no lock once, and lets them in', async () => {
  mockLevel = 0;
  await openApp();
  expect(shows('This phone has no lock')).toBe(true);
  expect(drawn).toEqual([]);

  await press('no-phone-lock-continue');
  expect(drawn).toEqual(['home']);
  expect(await AsyncStorage.getItem(TOLD_NO_PHONE_LOCK_KEY)).toBe('1');

  await act(async () => tree.unmount());
  drawn = [];
  await openApp();
  expect(shows('This phone has no lock')).toBe(false);
  expect(drawn).toEqual(['home']);
});

it('says it again when a lock was set and taken off in between', async () => {
  await AsyncStorage.setItem(TOLD_NO_PHONE_LOCK_KEY, '1');
  await openApp();
  await answerLock(true);
  expect(await AsyncStorage.getItem(TOLD_NO_PHONE_LOCK_KEY)).toBeNull();
});

it('asks each time the app is opened', async () => {
  await openApp();
  await answerLock(true);
  await act(async () => tree.unmount());
  drawn = [];
  await openApp();
  expect(shows(LOCKED)).toBe(true);
  expect(drawn).toEqual([]);
});

it('shows the offline screen over Home, not over the lock or the entry', async () => {
  mockOnline = false;
  await openApp();
  expect(shows(LOCKED)).toBe(true);
  await answerLock(true);
  expect(drawn).toEqual(['home', 'offline']);
});

describe('when the app is left', () => {
  let state: ((next: string) => void)[] = [];
  const goes = (next: string) =>
    act(async () => {
      for (const listener of [...state]) listener(next);
      await settle();
    });
  beforeEach(() => {
    state = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (next: string) => void) => {
      state.push(listener);
      return { remove: () => (state = state.filter((other) => other !== listener)) };
    }) as never);
  });

  it('covers the money at once, and lifts by itself after a short time', async () => {
    await openApp();
    await answerLock(true);
    // The cover of the start has gone up.
    await act(async () => settle(1900));
    expect(shows(LOCKED)).toBe(false);
    await goes('background');
    expect(shows(LOCKED)).toBe(true);
    await goes('active');
    await act(async () => settle(600));
    expect(shows(LOCKED)).toBe(false);
    expect(mockAnswers).toHaveLength(0);
    expect(drawn).toEqual(['home']);
  });

  it('begins each window with no cover to lift', async () => {
    await openApp();
    await answerLock(true);
    await goes('background');
    await act(async () => tree.unmount());
    drawn = [];
    await openApp();
    await answerLock(true);
    await act(async () => settle(1900));
    expect(drawn).toEqual(['home']);
    expect(shows(LOCKED)).toBe(false);
  });

  it('keeps the same cover for the lock after a longer time, and then goes back to the screen', async () => {
    await openApp();
    await answerLock(true);
    await act(async () => settle(1900));
    const now = Date.now();
    await goes('background');
    jest.spyOn(Date, 'now').mockReturnValue(now + BACKGROUND_GRACE_MS + 1000);
    await goes('active');
    expect(shows(LOCKED)).toBe(true);
    expect(mockAnswers).toHaveLength(1);
    await answerLock(true);
    expect(drawn[drawn.length - 1]).toBe('home');
  });
});
