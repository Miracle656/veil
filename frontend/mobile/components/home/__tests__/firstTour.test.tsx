/** The first thing somebody new sees on Home: how to be paid. */
import { act, byId, draw, press, SMALL, wordsOf } from '../../kit/testing';

import AsyncStorage from '@react-native-async-storage/async-storage';

import { endFirstTour, hasToured, SEEN_TUTORIAL_KEY } from '../../../lib/firstTour';
import { hasSeenWhatsNew, resetWhatsNewForTests } from '../../../lib/whatsNew';
import { FirstTour } from '../FirstTour';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: (to: string) => mockPush(to) }) }));
jest.mock('../../../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));

const settle = () => act(async () => new Promise((ok) => setTimeout(ok, 10)));
beforeEach(async () => {
  jest.clearAllMocks();
  resetWhatsNewForTests();
  await AsyncStorage.clear();
});

it('is one card that leads to Receive, and is over after that', async () => {
  const tree = draw(<FirstTour />, SMALL);
  await settle();
  expect(wordsOf(tree)).toEqual(expect.arrayContaining(['Get paid', 'Show my address']));
  press(tree, 'first-tour-receive');
  expect(mockPush).toHaveBeenCalledWith('/receive');
  // Being there ends it (hooks/useWhatsNew.ts).
  await act(() => endFirstTour());
  expect(byId(tree, 'first-tour')).toBeUndefined();
  act(() => tree.unmount());
});

it('can be closed, and then it does not come back, nor does What’s new of this release', async () => {
  const tree = draw(<FirstTour />);
  await settle();
  press(tree, 'first-tour-close');
  await settle();
  expect(byId(tree, 'first-tour')).toBeUndefined();
  expect(await hasToured()).toBe(true);
  expect(await hasSeenWhatsNew()).toBe(true);
  act(() => tree.unmount());
});

it('is not there for who has been here before', async () => {
  await AsyncStorage.setItem(SEEN_TUTORIAL_KEY, '1');
  const tree = draw(<FirstTour />);
  await settle();
  expect(byId(tree, 'first-tour')).toBeUndefined();
  act(() => tree.unmount());
});
