/** Settings, Security: it offers what the lock does, and says no more than that. */
import SecuritySettingsScreen from '../app/settings/security';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (element: unknown) => { toJSON: () => unknown };
};

async function draw() {
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(<SecuritySettingsScreen />);
  });
  return tree;
}

it('has the four times and no other control', async () => {
  const tree = await draw();
  const words = JSON.stringify(tree.toJSON());
  for (const time of ['5 minutes', '15 minutes', '30 minutes', 'Never']) expect(words).toContain(time);
  expect(words).not.toContain('switch');
  expect(words).not.toMatch(/biometric|face id/i);
});

it('says that opening the app always asks, whatever is chosen here', async () => {
  const words = JSON.stringify((await draw()).toJSON());
  expect(words).toContain('every time you open it');
  expect(words).not.toMatch(/auto-lock disabled/);
});
