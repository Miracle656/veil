/**
 * When a tap on a notification may move the app. The auto-lock runs next to it
 * here, as it does in app/_layout.tsx, because the two decide together.
 */
type Tap = { notification: { request: { identifier: string; content: { data: object } } } };

const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockStateListeners = new Set<(state: string) => void>();
const mockTapListeners = new Set<(tap: Tap) => void>();
let mockAppState = 'active';
let mockSegments: string[] = [];
let mockLastTap: Tap | null = null;

jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    get currentState() {
      return mockAppState;
    },
    addEventListener: (_type: string, listener: (state: string) => void) => {
      mockStateListeners.add(listener);
      return { remove: () => mockStateListeners.delete(listener) };
    },
  },
}));
jest.mock('expo-notifications', () => ({
  getLastNotificationResponseAsync: async () => mockLastTap,
  addNotificationResponseReceivedListener: (listener: (tap: Tap) => void) => {
    mockTapListeners.add(listener);
    return { remove: () => mockTapListeners.delete(listener) };
  },
}));
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useSegments: () => mockSegments,
  usePathname: () => '/dashboard',
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { executionEnvironment: 'standalone' },
  ExecutionEnvironment: { StoreClient: 'storeClient' },
}));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  getEnrolledLevelAsync: async () => 1,
}));
jest.mock('../../lib/appLock', () => ({
  createIdleWatcher: () => ({ start: () => undefined, stop: () => undefined }),
}));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => 'wallet' }));
jest.mock('../../lib/notificationPrefs', () => ({}));
jest.mock('../../lib/notifiedMovements', () => ({
  loadNotifiedMovements: async () => true,
  notifiedMovements: () => new Set<string>(),
  saveNotifiedMovements: async () => undefined,
}));
jest.mock('../../lib/activityFeed', () => ({ subscribeActivityFeed: () => () => undefined }));

import { noteLockShown } from '../../lib/lockReturn';
import { clearPendingRoute } from '../../lib/pendingRoute';
import { useInactivityLock } from '../useInactivityLock';
import { useNotifications } from '../useNotifications';

// react-test-renderer ships no types; this is the part of it used here.
type Tree = { update: (element: unknown) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (element: unknown) => Tree;
};

function Gates() {
  useInactivityLock();
  useNotifications();
  return null;
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

let tree: Tree;
let clock: jest.SpyInstance<number, []>;
let skipped = 0;
let count = 0;

/** A tap on a notification of its own, and the route it leads to. */
function newTap(): { tap: Tap; route: string } {
  const eventId = `op-${++count}`;
  return {
    tap: {
      notification: {
        request: {
          identifier: `notification-${count}`,
          content: { data: { route: '/transactions', eventType: 'received', eventId } },
        },
      },
    },
    route: `/transactions?eventId=${eventId}&eventType=received`,
  };
}

async function start(...segments: string[]): Promise<void> {
  mockSegments = segments;
  await act(async () => {
    tree = create(<Gates />);
    await settle();
  });
}

async function goTo(...segments: string[]): Promise<void> {
  mockSegments = segments;
  await act(async () => {
    tree.update(<Gates />);
    await settle();
  });
}

async function press(tap: Tap): Promise<void> {
  await act(async () => {
    mockTapListeners.forEach((listener) => listener(tap));
    await settle();
  });
}

async function appStateIs(state: string): Promise<void> {
  await act(async () => {
    mockAppState = state;
    [...mockStateListeners].forEach((listener) => listener(state));
    await settle();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAppState = 'active';
  mockLastTap = null;
  skipped = 0;
  const now = Date.now.bind(Date);
  clock = jest.spyOn(Date, 'now').mockImplementation(() => now() + skipped);
  clearPendingRoute();
  noteLockShown();
});

afterEach(() => {
  tree.unmount();
  clock.mockRestore();
});

it('opens the payment at once while the app is open', async () => {
  const { tap, route } = newTap();
  await start('(tabs)', 'dashboard');
  await press(tap);

  expect(mockRouter.push.mock.calls).toEqual([[route]]);
});

it('opens the payment after a short time away', async () => {
  const { tap, route } = newTap();
  await start('(tabs)', 'dashboard');
  await appStateIs('background');
  await press(tap);
  expect(mockRouter.push).not.toHaveBeenCalled();

  await appStateIs('active');
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(mockRouter.push.mock.calls).toEqual([[route]]);
});

it.each(['before', 'after'])(
  'waits for the unlock when the tap is reported %s a return that locks',
  async (order) => {
    const { tap, route } = newTap();
    await start('(tabs)', 'dashboard');
    await appStateIs('background');
    skipped = 61_000;
    if (order === 'before') await press(tap);
    await appStateIs('active');
    if (order === 'after') await press(tap);

    // The lock was asked for, and the router has not moved yet.
    expect(mockRouter.replace.mock.calls).toEqual([['/lock']]);
    expect(mockRouter.push).not.toHaveBeenCalled();

    await goTo('lock');
    expect(mockRouter.push).not.toHaveBeenCalled();

    await goTo('(tabs)', 'dashboard');
    expect(mockRouter.push.mock.calls).toEqual([[route]]);
  },
);

it('waits on the splash and opens the payment once, however often the tap is reported', async () => {
  const { tap, route } = newTap();
  mockLastTap = tap;
  await start();
  expect(mockRouter.push).not.toHaveBeenCalled();

  await goTo('(tabs)', 'dashboard');
  await press(tap);
  expect(mockRouter.push.mock.calls).toEqual([[route]]);
});

it('waits while the offline screen is up', async () => {
  const { tap, route } = newTap();
  await start('offline');
  await press(tap);
  expect(mockRouter.push).not.toHaveBeenCalled();

  await goTo('(tabs)', 'dashboard');
  expect(mockRouter.push.mock.calls).toEqual([[route]]);
});
