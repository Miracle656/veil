/**
 * Screen-level check for `app/settings/privacy.tsx` (#830).
 *
 * `lib/privacy/__tests__/settings.test.ts` covers the option rules; this
 * covers what the screen component itself renders — the privacy-commitment
 * footer, network-switch updates, and gating the crash-report switch on a DSN.
 */

import PrivacySettingsScreen from '../app/settings/privacy';
import { clearNetworkOverride, setNetwork } from '../lib/network';

jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }) }),
}));

type Instance = { props: Record<string, unknown>; children: (Instance | string)[] };
type TestNode = Instance & {
  findAllByProps: (p: object) => Instance[];
};
type Tree = { root: TestNode; unmount: () => void };
type Renderer = {
  act: (fn: () => Promise<void>) => Promise<void>;
  create: (el: unknown) => Tree;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

function text(node: Instance): string {
  return node.children.map((c) => (typeof c === 'string' ? c : text(c))).join('');
}

const trees: Tree[] = [];
const originalDsn = process.env.EXPO_PUBLIC_SENTRY_DSN;

async function renderScreen(): Promise<Tree> {
  let tree!: Tree;
  await renderer.act(async () => {
    tree = renderer.create(<PrivacySettingsScreen />);
  });
  trees.push(tree);
  return tree;
}

beforeEach(async () => {
  delete process.env.EXPO_PUBLIC_SENTRY_DSN;
  await clearNetworkOverride();
});

afterEach(async () => {
  while (trees.length > 0) {
    const tree = trees.pop()!;
    await renderer.act(async () => {
      tree.unmount();
    });
  }
  await clearNetworkOverride();
});

afterAll(() => {
  if (originalDsn === undefined) delete process.env.EXPO_PUBLIC_SENTRY_DSN;
  else process.env.EXPO_PUBLIC_SENTRY_DSN = originalDsn;
});

describe('PrivacySettingsScreen', () => {
  it('renders the privacy commitment footer note', async () => {
    const tree = await renderScreen();
    expect(text(tree.root)).toContain(
      'Veil never logs secret keys, balances, or transaction recipients to external services.',
    );
  });

  it('omits the crash-reports switch when no Sentry DSN is configured', async () => {
    const tree = await renderScreen();
    expect(tree.root.findAllByProps({ testID: 'crash-reports-toggle' })).toHaveLength(0);
  });

  it('updates the private-payments badge when switching to mainnet', async () => {
    const tree = await renderScreen();
    await renderer.act(async () => {
      await setNetwork('mainnet');
    });
    expect(text(tree.root)).toContain('Not available on mainnet');
  });
});
