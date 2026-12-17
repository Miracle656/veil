/**
 * The "Private payments are not available" screens (send, shield, unshield)
 * can open with nothing under them: a deep link, or the agent's "Open" button,
 * lands straight on one. Their Back button used to call `router.back()`
 * regardless, which threw "The action 'GO_BACK' was not handled by any
 * navigator" and left the user stuck. It now goes home when there is no
 * history, the same rule FlowHeader follows.
 */
import type { ReactElement } from 'react';

// The jest.mock calls below are hoisted above these imports, so the screens
// load against the mocks.
import ShieldScreen from '../app/privacy/shield';
import SendPrivateScreen from '../app/privacy/send';
import UnshieldScreen from '../app/privacy/unshield';

// mockRouter is read lazily, at render time, so it can be declared below.
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
}));
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }), isDark: true }),
}));
jest.mock('../hooks/useHiddenAmounts', () => ({ useHiddenAmounts: () => ({ mask: (v: string) => v }) }));
jest.mock('../hooks/useCurrency', () => ({ useCurrency: () => ({ format: (v: number) => String(v) }) }));
jest.mock('../hooks/usePrivacyRecoveryNotice', () => ({
  usePrivacyRecoveryNotice: () => ({ needsAck: false, acknowledge: jest.fn() }),
}));
// The gate under test: privacy off, as in every build that ships today.
jest.mock('../lib/privacy/config', () => ({ isPrivacyEnabled: () => false }));
jest.mock('../lib/privacy', () => ({
  shieldXlm: jest.fn(),
  sendPrivate: jest.fn(),
  unshieldXlm: jest.fn(),
}));
jest.mock('../lib/walletStore', () => ({ getWalletAddress: jest.fn(async () => null) }));
jest.mock('../lib/activity', () => ({ fetchDashboardData: jest.fn(async () => null) }));
jest.mock('../lib/fetchPrice', () => ({ fetchPrice: jest.fn(async () => null) }));
jest.mock('../components/FlowHeader', () => ({ FlowHeader: () => null }));
jest.mock('../components/RecoveryWarning', () => ({ RecoveryWarning: () => null }));
jest.mock('../components/SlideToConfirm', () => ({ SlideToConfirm: () => null }));
jest.mock('../components/ui/AddressChip', () => ({ truncateAddress: (a: string) => a }));

const mockRouter = {
  back: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
  canGoBack: jest.fn(() => false),
};

// No @types package ships for react-test-renderer; this is the slice used here.
type Instance = {
  props: Record<string, unknown>;
  findAll: (predicate: (node: Instance) => boolean) => Instance[];
};
type Tree = { root: Instance; unmount: () => void };
type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (el: unknown) => Tree;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

const SCREENS = [
  ['shield', ShieldScreen],
  ['send', SendPrivateScreen],
  ['unshield', UnshieldScreen],
] as const;

async function pressBack(Screen: () => ReactElement | null) {
  let tree: Tree | undefined;
  await renderer.act(async () => {
    tree = renderer.create(<Screen />);
  });
  const backs = tree!.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function' &&
      node.findAll((child) => child.props.children === 'Back').length > 0,
  );
  expect(backs.length).toBeGreaterThan(0);
  await renderer.act(async () => {
    (backs[0].props.onPress as () => void)();
  });
  await renderer.act(async () => {
    tree!.unmount();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe.each(SCREENS)('privacy %s screen with the feature off', (_name, Screen) => {
  it('goes home when there is nothing to go back to', async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await pressBack(Screen);
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith('/dashboard');
  });

  it('goes back when it was opened from another screen', async () => {
    mockRouter.canGoBack.mockReturnValue(true);
    await pressBack(Screen);
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});
