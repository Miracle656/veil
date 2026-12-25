/** The covered card: when it asks, what it does with each answer, and how it goes. */

import { AppState, BackHandler } from 'react-native';

import { SafeAreaProvider } from 'react-native-safe-area-context';

import { PHONE } from '../kit/testing';
import { LockView } from '../LockView';
import { noteDrawn, noteOpeningScreen } from '../start/clocks';

type Result = 'unlocked' | 'no-phone-lock' | 'cancelled' | 'failed';
let mockAnswers: ((result: Result) => void)[] = [];
const mockDrop = jest.fn(async () => undefined);

jest.mock('../../lib/startLock', () => ({
  askPhoneLock: () => new Promise((resolve) => mockAnswers.push(resolve)),
  dropPhoneLockQuestion: () => mockDrop(),
}));
jest.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('expo-router', () => ({ usePathname: () => '/', useFocusEffect: () => undefined, useRouter: () => ({}) }));

type Node = { props: Record<string, any>; findAll: (match: (node: Node) => boolean) => Node[] };
type Tree = { update: (element: unknown) => void; toJSON: () => unknown; unmount: () => void; root: Node };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (element: unknown) => Tree;
};

const unlocked = jest.fn();
const noPhoneLock = jest.fn();
let tree: Tree;
let back: (() => boolean | null | undefined) | undefined;
let stateListeners: ((state: string) => void)[] = [];
let exit: jest.SpyInstance;

const gone = jest.fn();
const cover = (is?: 'locked' | 'away' | 'open') => (
  <SafeAreaProvider initialMetrics={PHONE}>
    <LockView is={is} onUnlocked={unlocked} onNoPhoneLock={noPhoneLock} onGone={gone} />
  </SafeAreaProvider>
);
async function show(appState: string, is?: 'locked' | 'away'): Promise<void> {
  (AppState as { currentState: unknown }).currentState = appState;
  await act(async () => {
    tree = create(cover(is));
  });
}
const becomes = (is: 'locked' | 'away' | 'open') => act(async () => tree.update(cover(is)));
const answer = (index: number, result: Result) =>
  act(async () => {
    mockAnswers[index](result);
  });
const pressUnlock = () =>
  act(async () => {
    tree.root
      .findAll((n) => n.props.testID === 'lock-unlock-button' && Boolean(n.props.onPress))[0]
      .props.onPress();
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockAnswers = [];
  stateListeners = [];
  back = undefined;
  exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => undefined as never);
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_type, listener) => {
    back = listener;
    return { remove: () => undefined };
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    stateListeners.push(listener as never);
    return { remove: () => undefined } as never;
  });
});
afterEach(async () => {
  await act(async () => tree.unmount());
  jest.restoreAllMocks();
});

it('asks at once when the app is in front', async () => {
  await show('active');
  expect(mockAnswers).toHaveLength(1);
  await answer(0, 'unlocked');
  expect(unlocked).toHaveBeenCalledTimes(1);
  // It does not offer "Unlock" once more while Home is being drawn.
  expect(JSON.stringify(tree.toJSON())).toContain('Waiting for you');
});

it('waits with the question until the app is in front', async () => {
  await show('background');
  expect(mockAnswers).toHaveLength(0);
  await act(async () => stateListeners.forEach((listener) => listener('active')));
  expect(mockAnswers).toHaveLength(1);
});

it('lets somebody in whose phone has no lock', async () => {
  await show('active');
  await answer(0, 'no-phone-lock');
  expect(noPhoneLock).toHaveBeenCalledTimes(1);
  expect(unlocked).not.toHaveBeenCalled();
});

it('says so when it did not work, and stays', async () => {
  await show('active');
  await answer(0, 'failed');
  expect(JSON.stringify(tree.toJSON())).toContain('That did not work');
  expect(unlocked).not.toHaveBeenCalled();
});

it('stays, without a word, when the person closed the question', async () => {
  await show('active');
  await answer(0, 'cancelled');
  expect(JSON.stringify(tree.toJSON())).not.toContain('That did not work');
  expect(unlocked).not.toHaveBeenCalled();
});

it('waits with the question until the card has landed', async () => {
  noteOpeningScreen(true);
  await show('active');
  expect(mockAnswers).toHaveLength(0);
  await act(async () => noteOpeningScreen(false));
  expect(mockAnswers).toHaveLength(1);
});

it('covers the money of an app that was left, and asks nothing', async () => {
  await show('background', 'away');
  expect(JSON.stringify(tree.toJSON())).toContain('Your money is covered');
  await act(async () => stateListeners.forEach((listener) => listener('active')));
  expect(mockAnswers).toHaveLength(0);
});

it('lifts once the screen below is there', async () => {
  await show('active');
  // The cover itself has been drawn long before anybody answers.
  await act(async () => new Promise((ok) => setTimeout(ok, 80)));
  await answer(0, 'unlocked');
  await becomes('open');
  expect(gone).not.toHaveBeenCalled();
  await act(async () => noteDrawn());
  expect(gone).toHaveBeenCalledTimes(1);
});

it('asks again when the lock comes back while the cover is still there', async () => {
  await show('active', 'away');
  await becomes('locked');
  expect(mockAnswers).toHaveLength(1);
});

it('is never a dead end: a lost question is taken back and asked again', async () => {
  jest.useFakeTimers();
  await show('active');
  // While the phone asks there is nothing to press, and after a while there is again.
  expect(JSON.stringify(tree.toJSON())).toContain('Waiting for you');
  await act(async () => jest.advanceTimersByTime(3100));
  jest.useRealTimers();
  await pressUnlock();
  expect(mockDrop).toHaveBeenCalledTimes(1);
  expect(mockAnswers).toHaveLength(2);
  // The old question answers late, as taken back. That is not a failure.
  await answer(0, 'failed');
  expect(JSON.stringify(tree.toJSON())).not.toContain('That did not work');
  await answer(1, 'unlocked');
  expect(unlocked).toHaveBeenCalledTimes(1);
});

it('leaves the app on Back, and never the lock', async () => {
  await show('active');
  expect(back!()).toBe(true);
  expect(exit).toHaveBeenCalledTimes(1);
  expect(unlocked).not.toHaveBeenCalled();
});
