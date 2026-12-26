/**
 * When a tap on a notification, or a link, may move the app. The auto-lock runs next to it
 * here, as it does in app/_layout.tsx, because the two decide together.
 */
type Tap = { notification: { request: { identifier: string; content: { data: object } } } };

const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockStateListeners = new Set<(state: string) => void>();
const mockTapListeners = new Set<(tap: Tap) => void>();
let mockAppState = 'active';
let mockSegments: string[] = [];
let mockLastTap: Tap | null = null;
let mockPath = '/dashboard';
let mockParams: Record<string, string> = {};
let mockHasWallet = true;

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
  usePathname: () => mockPath,
  useGlobalSearchParams: () => mockParams,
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
jest.mock('../../lib/walletStore', () => ({ hasStoredWallet: async () => mockHasWallet }));
jest.mock('../../lib/notificationPrefs', () => ({}));
jest.mock('../../lib/notifiedMovements', () => ({
  loadNotifiedMovements: async () => true,
  notifiedMovements: () => new Set<string>(),
  saveNotifiedMovements: async () => undefined,
}));
jest.mock('../../lib/activityFeed', () => ({ subscribeActivityFeed: () => () => undefined }));

import { redirectSystemPath } from '../../app/+native-intent';
import { noteUnlocked, takeLockReturn } from '../../lib/lockReturn';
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
  mockPath = '/dashboard';
  mockParams = {};
  mockHasWallet = true;
  noteUnlocked();
  takeLockReturn();
});

afterEach(async () => {
  await act(async () => tree.unmount());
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

describe('a link that reaches the running app', () => {
  const LINK = 'https://app.useveilapp.xyz/claim/0000000012345678#s=x';
  /** Where the key of the link stands in memory is counted up, and is not part of what is looked at here. */
  const TARGET = expect.stringMatching(/^\/claim\?id=0000000012345678&k=link-\d+$/);
  const arrives = () => redirectSystemPath({ path: LINK, initial: false });

  it('opens at once while the wallet is open', async () => {
    await start('(tabs)', 'dashboard');
    expect(arrives()).toEqual(TARGET);
  });

  it('opens at once after a short time away', async () => {
    await start('(tabs)', 'dashboard');
    await appStateIs('background');
    skipped = 30_000;
    expect(arrives()).toEqual(TARGET);
  });

  it.each(['before', 'after'])(
    'waits for the unlock when it arrives %s a return that locks',
    async (order) => {
      await start('(tabs)', 'dashboard');
      await appStateIs('background');
      skipped = 61_000;
      if (order === 'before') expect(arrives()).toBe('');
      await appStateIs('active');
      if (order === 'after') expect(arrives()).toBe('');

      await goTo('lock');
      expect(mockRouter.push).not.toHaveBeenCalled();

      noteUnlocked();
      await goTo('(tabs)', 'dashboard');
      expect(mockRouter.push.mock.calls).toEqual([[TARGET]]);
    },
  );

  it('waits while the lock screen is up', async () => {
    await start('lock');
    expect(arrives()).toBe('');
  });

  it('is not held up on a phone without a wallet', async () => {
    mockHasWallet = false;
    await start('welcome');
    await appStateIs('background');
    skipped = 61_000;
    expect(arrives()).toEqual(TARGET);
    await appStateIs('active');
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

describe('the lock after a time away', () => {
  const goAwayFor = async (ms: number) => {
    await appStateIs('background');
    skipped += ms;
    await appStateIs('active');
  };

  it('comes back to the same payment, not to an empty form', async () => {
    mockPath = '/send';
    mockParams = { to: 'GABC', amount: '5' };
    await start('send');
    await goAwayFor(61_000);
    expect(mockRouter.replace.mock.calls).toEqual([['/lock']]);
    expect(takeLockReturn()).toBe('/send?to=GABC&amount=5');
  });

  it('does not repeat what the path already says', async () => {
    mockPath = '/token/XLM';
    mockParams = { id: 'XLM' };
    await start('token', '[id]');
    await goAwayFor(61_000);
    expect(takeLockReturn()).toBe('/token/XLM');
  });

  it('is on from the moment the first wallet is made', async () => {
    mockHasWallet = false;
    mockPath = '/create-wallet';
    await start('create-wallet');
    mockHasWallet = true;
    mockPath = '/dashboard';
    await goTo('(tabs)', 'dashboard');
    await goAwayFor(61_000);
    expect(mockRouter.replace.mock.calls).toEqual([['/lock']]);
  });

  it('is off again once the wallet is removed', async () => {
    await start('(tabs)', 'dashboard');
    mockHasWallet = false;
    mockPath = '/welcome';
    await goTo('(onboarding)', 'welcome');
    await goAwayFor(61_000);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});
