/**
 * The offline screen must be easy to leave and must not come back on its own.
 * NetInfo is played as it behaves: before every new check, also after a failed
 * one, it says it does not know (`isInternetReachable: null`).
 */
import OfflineScreen from '../app/offline';
import { ConnectivityGate } from '../components/ConnectivityGate';
import { ConnectivityProvider } from '../lib/connectivity';
import { resetOfflineScreenForTests, STEADY_MS } from '../lib/offlineScreen';

type Report = { isConnected: boolean; isInternetReachable: boolean | null; type: string };
let mockListeners = new Set<(state: Report) => void>();
let mockNow: Report;
let mockStack: string[] = [];
const mockRerender = { current: () => undefined as void };

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    configure: () => undefined,
    addEventListener: (listener: (state: Report) => void) => {
      mockListeners.add(listener);
      listener(mockNow);
      return () => mockListeners.delete(listener);
    },
    // As the real one: it starts a new check and hands back "not known yet".
    refresh: async () => {
      mockNow = { ...mockNow, isInternetReachable: mockNow.isConnected ? null : false };
      mockListeners.forEach((listener) => listener(mockNow));
      return mockNow;
    },
  },
}));
jest.mock('../lib/outbox', () => ({
  enqueueOutboxAction: jest.fn(),
  flushOutbox: jest.fn(async () => ({})),
  hydrateOutbox: jest.fn(async () => undefined),
  subscribeOutbox: () => () => undefined,
}));
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ isDark: true, colors: new Proxy({}, { get: () => '#000000' }) }),
}));
jest.mock('expo-router', () => {
  const top = () => mockStack[mockStack.length - 1];
  const router = {
    push: (to: string) => {
      mockStack.push(to);
      mockRerender.current();
    },
    back: () => {
      mockStack.pop();
      mockRerender.current();
    },
    replace: (to: string) => {
      mockStack[mockStack.length - 1] = to;
      mockRerender.current();
    },
    canGoBack: () => mockStack.length > 1,
  };
  return {
    useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
    useRouter: () => router,
    useSegments: () => (top() === '/' ? [] : [top().slice(1)]),
  };
});

type Node = { props: Record<string, any>; findAll: (match: (node: Node) => boolean) => Node[] };
type Tree = { toJSON: () => unknown; unmount: () => void; root: Node };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require('react-test-renderer') as {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (element: unknown) => Tree;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useReducer } = require('react') as typeof import('react');

function App() {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  mockRerender.current = rerender;
  return (
    <ConnectivityProvider>
      <ConnectivityGate />
      {mockStack[mockStack.length - 1] === '/offline' ? <OfflineScreen /> : null}
    </ConnectivityProvider>
  );
}

let tree: Tree;
const WIFI = { isConnected: true, type: 'wifi' };

async function reports(isInternetReachable: boolean | null, isConnected = true): Promise<void> {
  await act(async () => {
    mockNow = { ...WIFI, isConnected, isInternetReachable };
    mockListeners.forEach((listener) => listener(mockNow));
  });
}
async function open(stack: string[], reachable: boolean | null = true): Promise<void> {
  mockStack = stack;
  mockNow = { ...WIFI, isInternetReachable: reachable };
  await act(async () => {
    tree = create(<App />);
  });
}
async function press(testID: string): Promise<void> {
  await act(async () => {
    tree.root
      .findAll((n) => n.props.testID === testID && Boolean(n.props.onPress))[0]
      .props.onPress();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockListeners = new Set();
  resetOfflineScreenForTests();
});
afterEach(async () => {
  await act(async () => tree.unmount());
  jest.useRealTimers();
});

it('covers the app when the connection goes, and leaves when it is back', async () => {
  await open(['/dashboard', '/send']);
  await reports(false);
  expect(mockStack).toEqual(['/dashboard', '/send', '/offline']);
  await reports(null);
  expect(mockStack).toEqual(['/dashboard', '/send', '/offline']);
  await reports(true);
  expect(mockStack).toEqual(['/dashboard', '/send']);
});

it('stays away after Continue anyway, however often the check fails again', async () => {
  await open(['/dashboard'], false);
  expect(mockStack).toEqual(['/dashboard', '/offline']);
  await press('offline-continue-button');
  expect(mockStack).toEqual(['/dashboard']);

  for (let i = 0; i < 5; i++) {
    await reports(null);
    await reports(false);
  }
  expect(mockStack).toEqual(['/dashboard']);

  // One lucky check in between changes nothing either.
  await reports(true);
  await reports(null);
  await reports(false);
  expect(mockStack).toEqual(['/dashboard']);
});

it('comes again for a new loss, once the connection has held', async () => {
  await open(['/dashboard'], false);
  await press('offline-continue-button');
  await reports(true);
  jest.advanceTimersByTime(STEADY_MS);
  await reports(false);
  expect(mockStack).toEqual(['/dashboard', '/offline']);
});

it('waits for the answer on Try again, and says when there is still nothing', async () => {
  await open(['/dashboard'], false);
  await press('offline-retry-button');
  expect(mockStack).toEqual(['/dashboard', '/offline']);
  expect(JSON.stringify(tree.toJSON())).toContain('Looking');
  await reports(false);
  expect(mockStack).toEqual(['/dashboard', '/offline']);
  expect(JSON.stringify(tree.toJSON())).toContain('Still no connection');
});

it('says what it knows of a payment that was on its way: that it shows itself later', async () => {
  await open(['/dashboard', '/send'], false);
  const words = JSON.stringify(tree.toJSON());
  expect(words).toContain('Veil needs the internet to show your money and to send it. If you were just sending something, you will see what became of it when the connection is back.');
  expect(words).not.toContain('Your money is where it was');
});

it('goes back one screen, not two, when Try again finds a connection', async () => {
  await open(['/dashboard', '/send'], true);
  await reports(false);
  await press('offline-retry-button');
  await reports(true);
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
  expect(mockStack).toEqual(['/dashboard', '/send']);
});

it('goes to the start when there is no screen underneath', async () => {
  await open(['/dashboard'], false);
  mockStack = ['/offline'];
  await press('offline-continue-button');
  expect(mockStack).toEqual(['/']);
});

it.each(['/', '/lock'])('does not cover %s', async (screen) => {
  await open([screen], false);
  expect(mockStack).toEqual([screen]);
});
