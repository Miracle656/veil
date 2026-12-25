/** The opening: how long the mark stands, and that it always goes. */
import { act, byId, draw, wordsOf, type Tree } from '../kit/testing';

import { AccessibilityInfo } from 'react-native';

import { HOLD_MS, noteDrawn, PATIENCE_MS, rise, RISE_MS } from '../start/clocks';
import { BrandSplash } from '../BrandSplash';

jest.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true }) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('expo-router', () => ({ usePathname: () => '/' }));

const onDone = jest.fn();
let tree: Tree;
const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
const show = async (reduceMotion = false) => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(reduceMotion);
  tree = draw(<BrandSplash onDone={onDone} />);
  await act(async () => undefined);
};
const up = () => !!byId(tree, 'brand-splash');

beforeEach(() => {
  jest.useFakeTimers();
  onDone.mockClear();
});
afterEach(() => {
  act(() => tree.unmount());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('shows the mark and no words, on the ground Android has drawn', async () => {
  await show();
  expect(wordsOf(tree)).toEqual([]);
  expect(byId(tree, 'splash-mark')).toBeDefined();
  expect(byId(tree, 'brand-splash')?.props.accessibilityLabel).toBe('Veil');
  expect(JSON.stringify(byId(tree, 'splash-ground')?.props.style)).toContain('#0F0F0F');
});

it('stands until there is a screen underneath, however long that takes', async () => {
  await show(true);
  await wait(HOLD_MS + 900);
  expect(up()).toBe(true);
  expect(onDone).not.toHaveBeenCalled();
  await act(async () => noteDrawn());
  expect(up()).toBe(false);
  expect(onDone).toHaveBeenCalledTimes(1);
});

it('keeps nobody waiting for a screen that never says it is there', async () => {
  await show();
  await wait(PATIENCE_MS + 20);
  expect(up()).toBe(false);
  expect(onDone).toHaveBeenCalledTimes(1);
  // What comes up from below stands in its place, whatever happened.
  expect(rise.value).toBe(RISE_MS);
});

it('goes when its time is over, and says so once', async () => {
  await show();
  await wait(HOLD_MS + 10);
  await act(async () => noteDrawn());
  await wait(RISE_MS + 500);
  expect(up()).toBe(false);
  expect(onDone).toHaveBeenCalledTimes(1);
});

it('does not call back after it has been taken away early', async () => {
  await show();
  act(() => tree.unmount());
  await wait(PATIENCE_MS * 2);
  expect(onDone).not.toHaveBeenCalled();
});
