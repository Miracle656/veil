/** What's new in the running app: which screens let it come up, and which do not. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { hasToured, isFirstTour, SEEN_TUTORIAL_KEY } from '../../lib/firstTour';
import { noteLockShown, noteUnlocked } from '../../lib/lockReturn';
import { clearPendingRoute, setPendingRoute } from '../../lib/pendingRoute';
import {
  askForWhatsNew,
  markWhatsNewSeen,
  noteBusy,
  noteOpened,
  resetWhatsNewForTests,
  startVisit,
  type WhatsNewCard,
} from '../../lib/whatsNew';
import { getWalletMode } from '../../lib/walletMode';
import { useWhatsNew, type UseWhatsNew } from '../useWhatsNew';

let mockPath = '/';
let mockQuestionSettled: Promise<boolean> = Promise.resolve(true);
const mockPush = jest.fn();

jest.mock('expo-router', () => {
  const router = { navigate: (to: string) => mockPush(to) };
  return { useRouter: () => router, usePathname: () => mockPath };
});
jest.mock('../usePushRegistration', () => ({
  notificationQuestionSettled: () => mockQuestionSettled,
}));

type Tree = { update: (element: unknown) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (element: unknown) => Tree;
};

let tree: Tree;
let now: UseWhatsNew;

function Viewer() {
  now = useWhatsNew();
  return null;
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

async function start(path: string): Promise<void> {
  mockPath = path;
  await act(async () => {
    tree = create(<Viewer />);
    await settle();
  });
}
async function goTo(path: string): Promise<void> {
  mockPath = path;
  await act(async () => {
    tree.update(<Viewer />);
    await settle();
  });
}
const does = (what: () => void) =>
  act(async () => {
    what();
    await settle();
  });

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem(SEEN_TUTORIAL_KEY, '1');
  mockPush.mockClear();
  mockQuestionSettled = Promise.resolve(true);
  resetWhatsNewForTests();
  clearPendingRoute();
  noteUnlocked();
});
afterEach(() => act(async () => tree.unmount()));

it('comes up on Home, after the opening screen', async () => {
  await start('/');
  await goTo('/dashboard');
  expect(now.open).toBeNull();
  await does(noteOpened);
  expect(now.open?.cards.length).toBeGreaterThan(0);
});

it('does not come back when somebody closes it and returns to Home', async () => {
  noteOpened();
  await start('/dashboard');
  await does(() => now.close());
  expect(now.open).toBeNull();
  await goTo('/send');
  await goTo('/dashboard');
  expect(now.open).toBeNull();
});

it.each(['/claim', '/send', '/pay', '/transactions', '/token/XLM', '/create-wallet', '/login'])(
  'leaves a visit alone that began at %s, also when it gets to Home',
  async (path) => {
    noteOpened();
    await start(path);
    await goTo('/dashboard');
    expect(now.open).toBeNull();
  },
);

it('does not come up while a notification waits, nor after it was opened', async () => {
  noteOpened();
  setPendingRoute('/transactions');
  noteBusy();
  await start('/dashboard');
  expect(now.open).toBeNull();
  clearPendingRoute();
  await goTo('/transactions');
  await goTo('/dashboard');
  expect(now.open).toBeNull();
});

it('closes when a link comes in, and when the app locks', async () => {
  noteOpened();
  await start('/dashboard');
  expect(now.open).not.toBeNull();
  await does(noteBusy);
  expect(now.open).toBeNull();

  await does(() => void askForWhatsNew());
  expect(now.open).not.toBeNull();
  await does(noteLockShown);
  expect(now.open).toBeNull();
});

it.each(['/create-wallet', '/login', '/recover'])('lets somebody new go straight to Home from %s, and does not come at their next start either', async (path) => {
  noteOpened();
  await AsyncStorage.removeItem(SEEN_TUTORIAL_KEY);
  await start('/');
  await goTo('/welcome');
  await goTo(path);
  await goTo('/dashboard');
  expect(now.open).toBeNull();
  expect(await isFirstTour()).toBe(true);
  // They see how to be paid, and that was the tour.
  await goTo('/receive');
  expect(await isFirstTour()).toBe(false);
  expect(await hasToured()).toBe(true);
  resetWhatsNewForTests();
  noteOpened();
  await act(async () => tree.unmount());
  await start('/dashboard');
  expect(now.open).toBeNull();
  // It is there for who asks.
  await does(() => void askForWhatsNew());
  expect(now.open).not.toBeNull();
});

it('waits for the question about notifications', async () => {
  noteOpened();
  let answered: (value: boolean) => void = () => undefined;
  mockQuestionSettled = new Promise((resolve) => (answered = resolve));
  await start('/dashboard');
  expect(now.open).toBeNull();
  await does(() => answered(true));
  expect(now.open).not.toBeNull();
});

it('counts as gone through when this release was seen before', async () => {
  noteOpened();
  await markWhatsNewSeen();
  await AsyncStorage.removeItem(SEEN_TUTORIAL_KEY);
  await start('/dashboard');
  expect(now.open).toBeNull();
  expect(await hasToured()).toBe(true);
});

it('comes up after an unlock that goes back to Home', async () => {
  noteOpened();
  await start('/transactions');
  await goTo('/lock');
  await does(startVisit);
  await goTo('/dashboard');
  expect(now.open).not.toBeNull();
});

it('goes where a card points', async () => {
  noteOpened();
  await start('/dashboard');
  await does(() => now.tryIt({ id: 'perps', route: '/dashboard?tool=perps' } as WhatsNewCard));
  expect(now.open).toBeNull();
  expect(mockPush.mock.calls).toEqual([['/dashboard?tool=perps']]);
});

it('tries the switch on Home itself: Basic for a moment, then DeFi', async () => {
  noteOpened();
  await start('/settings');
  await does(() => now.tryIt({ id: 'mode-switch', route: '/dashboard' } as WhatsNewCard));
  expect(mockPush.mock.calls).toEqual([['/dashboard']]);
  expect(getWalletMode()).toBe('basic');
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 450)));
  expect(getWalletMode()).toBe('defi');
});
