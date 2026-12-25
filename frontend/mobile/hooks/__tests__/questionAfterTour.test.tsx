/** The phone's question about notifications never lies over the first tour. */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { noteToured } from '../../lib/firstTour';
import { resetPushRegistrationForTests, usePushRegistration } from '../usePushRegistration';

const mockAsk = jest.fn(async () => ({ status: 'denied' }));
jest.mock('../../lib/pushToken', () => ({
  ensurePushRegistration: () => mockAsk(),
  watchPushTokenRotation: () => () => undefined,
}));
jest.mock('../../lib/walletStore', () => ({ getWalletAddress: async () => 'a wallet' }));
jest.mock('expo-router', () => ({ useSegments: () => ['(tabs)'] }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (element: unknown) => { unmount: () => void };
};
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

function Home() {
  usePushRegistration();
  return null;
}

beforeEach(async () => {
  resetPushRegistrationForTests();
  mockAsk.mockClear();
  await AsyncStorage.clear();
});

it('asks when the tour has been closed, in the same visit', async () => {
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<Home />);
    await settle();
  });
  expect(mockAsk).not.toHaveBeenCalled();

  // What's new was closed (hooks/useWhatsNew.ts).
  await act(async () => {
    await noteToured();
    await settle();
  });
  expect(mockAsk).toHaveBeenCalledTimes(1);
  await act(async () => tree.unmount());
});
