/**
 * Mobile BackstopDisclosure & Earn card tests (#1301).
 *
 * Verifies:
 *   - The disclosure renders all required sentences (first-loss insurance, 17-day queue,
 *     not a savings account/deposit) before any deposit action is reachable
 *   - Ticking records a local acknowledgement with timestamp + poolId in SecureStore
 *   - Unticking clears the stored acknowledgement and disables the deposit action
 *   - Returning users with a stored acknowledgement hydrate with both checkbox and parent
 *     callback synchronized (never a ticked box with a disabled Deposit button)
 *   - Theme tokens are used for both dark and light modes (no hardcoded colours)
 *   - Earn screen renders the Backstop card separately with no APY/rate comparison
 */

import React, { useState } from 'react';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { THEMES, type ThemeColors } from '../lib/theme';
import {
  BACKSTOP_DISCLOSURE_COPY,
  BackstopDisclosure,
  backstopAcknowledgementKey,
  getBackstopAcknowledgement,
  hasAcknowledgedBackstop,
  recordBackstopAcknowledgement,
} from '../components/BackstopDisclosure';
import { Button } from '../components/ui';
import EarnRoute from '../app/(tabs)/earn';

const mockWallet = StrKey.encodeContract(Buffer.alloc(32, 7));
const mockSecret = Keypair.random().secret();
const mockLoadBlendPools = jest.fn();
const mockLoadBlendPositions = jest.fn();
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
const mockSearchParams = {};
const mockWalletObj = { deploy: jest.fn() };
const mockMainnetNetwork = {
  name: 'mainnet',
  displayName: 'Stellar Mainnet',
  rpcUrl: 'https://mainnet.sorobanrpc.com',
  horizonUrl: 'https://horizon.stellar.org',
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
  factoryContractId: 'CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK',
  friendbotUrl: null,
};

let mockThemeColors: ThemeColors = THEMES.dark;
let mockIsDark = true;

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  const deleteItemAsync = jest.fn(async (key: string) => {
    store.delete(key);
  });
  return {
    __store: store,
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    deleteItemAsync,
  };
});

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockSearchParams,
}));

jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: mockThemeColors,
    isDark: mockIsDark,
  }),
}));

jest.mock('../hooks/useHiddenAmounts', () => ({
  useHiddenAmounts: () => ({ mask: (v: string) => v, hidden: false }),
}));

jest.mock('../hooks/useNetwork', () => ({
  useNetwork: () => ({
    networkName: 'mainnet',
    network: mockMainnetNetwork,
  }),
}));

jest.mock('../components/WalletProvider', () => ({
  useWallet: () => ({ wallet: mockWalletObj }),
}));

jest.mock('../lib/walletStore', () => ({
  getWalletAddress: jest.fn(async () => mockWallet),
  getSignerSecret: jest.fn(async () => mockSecret),
}));

jest.mock('../lib/blend', () => {
  const actual = jest.requireActual('../lib/blend');
  return {
    ...actual,
    loadBlendPools: (...args: unknown[]) => mockLoadBlendPools(...args),
    loadBlendPositions: (...args: unknown[]) => mockLoadBlendPositions(...args),
  };
});

jest.mock('../lib/earnFunding', () => ({
  loadEarnBalances: jest.fn(async () => ({ inSpending: 50, inWallet: 50 })),
  fundDeposit: jest.fn(),
}));

jest.mock('../lib/passkey', () => ({
  requirePasskey: jest.fn(),
}));

jest.mock('../lib/sorobanTx', () => ({
  signAndSubmitSorobanXdr: jest.fn(),
}));

type Instance = {
  type?: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
};
type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (el: unknown) => {
    root: Instance & {
      findByProps: (p: object) => Instance;
      findAllByProps: (p: object) => Instance[];
    };
    unmount: () => void;
  };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

function collectText(node: Instance | string): string {
  const parts: string[] = [];
  const walk = (current: Instance | string) => {
    if (typeof current === 'string') {
      parts.push(current);
      return;
    }
    if (current && Array.isArray(current.children)) {
      current.children.forEach(walk);
    }
  };
  walk(node);
  return parts.join(' ');
}

function flattenNodes(root: Instance): Instance[] {
  const order: Instance[] = [];
  const walk = (node: Instance | string) => {
    if (typeof node === 'string' || !node) return;
    order.push(node);
    if (Array.isArray(node.children)) {
      node.children.forEach(walk);
    }
  };
  walk(root);
  return order;
}

const TEST_POOL_ID = 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD';

jest.setTimeout(60_000);

describe('Mobile BackstopDisclosure (#1301)', () => {
  const secureStoreMock = jest.requireMock('expo-secure-store') as {
    __store: Map<string, string>;
    deleteItemAsync: jest.Mock;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    secureStoreMock.__store.clear();
    mockThemeColors = THEMES.dark;
    mockIsDark = true;
    mockLoadBlendPools.mockResolvedValue([
      {
        id: TEST_POOL_ID,
        name: 'Fixed',
        reserves: [
          {
            assetId: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
            code: 'USDC',
            supplyApy: 0.05,
            totalSupply: '1000000000',
          },
        ],
      },
    ]);
    mockLoadBlendPositions.mockResolvedValue([]);
  });

  it('renders the disclosure before the deposit action is reachable and gates until ticked', async () => {
    function Harness() {
      const [parentAck, setParentAck] = useState(false);
      return (
        <BackstopDisclosure
          poolId={TEST_POOL_ID}
          poolName="Fixed"
          onAcknowledgeChange={(ack) => setParentAck(ack)}
        >
          {({ acknowledged }) => (
            <Button label="Deposit" disabled={!acknowledged || !parentAck} onPress={() => {}} />
          )}
        </BackstopDisclosure>
      );
    }

    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(async () => {
      tree = renderer.create(<Harness />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const nodes = flattenNodes(tree.root);
    const insuringNode = tree.root.findByProps({ testID: 'backstop-sentence-insuring' });
    const lossNode = tree.root.findByProps({ testID: 'backstop-sentence-loss' });
    const notSavingsNode = tree.root.findByProps({ testID: 'backstop-sentence-not-savings' });
    const mechanismNode = tree.root.findByProps({ testID: 'backstop-mechanism' });
    const gatedNode = tree.root.findByProps({ testID: 'backstop-gated-content' });
    const depositBtn = () => tree.root.findByProps({ label: 'Deposit' });

    expect(collectText(insuringNode)).toBe(BACKSTOP_DISCLOSURE_COPY.INSURING_POOL);
    expect(collectText(lossNode)).toBe(BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE);
    expect(collectText(notSavingsNode)).toBe(BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT);
    expect(collectText(mechanismNode)).toContain('first-loss capital');
    expect(collectText(mechanismNode)).toContain('17-day queue');

    // Disclosure elements precede the gated deposit container
    expect(nodes.indexOf(insuringNode)).toBeLessThan(nodes.indexOf(gatedNode));
    expect(nodes.indexOf(lossNode)).toBeLessThan(nodes.indexOf(gatedNode));
    expect(nodes.indexOf(notSavingsNode)).toBeLessThan(nodes.indexOf(gatedNode));
    expect(nodes.indexOf(mechanismNode)).toBeLessThan(nodes.indexOf(gatedNode));

    expect(gatedNode.props.pointerEvents).toBe('none');
    expect(depositBtn().props.disabled).toBe(true);

    // Tick checkbox -> records acknowledgement and enables Deposit
    const checkbox = () => tree.root.findByProps({ testID: 'backstop-acknowledge-checkbox' });
    await renderer.act(async () => {
      (checkbox().props.onPress as () => void)();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(checkbox().props.accessibilityState).toEqual({ checked: true });
    expect(tree.root.findByProps({ testID: 'backstop-gated-content' }).props.pointerEvents).toBe(
      'auto',
    );
    expect(depositBtn().props.disabled).toBe(false);
    expect(await hasAcknowledgedBackstop(TEST_POOL_ID)).toBe(true);
    const saved = await getBackstopAcknowledgement(TEST_POOL_ID);
    expect(saved?.poolId).toBe(TEST_POOL_ID);
    expect(Number.isNaN(Date.parse(saved?.timestamp ?? ''))).toBe(false);

    // Untick checkbox -> clears stored acknowledgement and disables Deposit again
    await renderer.act(async () => {
      (checkbox().props.onPress as () => void)();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(secureStoreMock.deleteItemAsync).toHaveBeenCalledWith(
      backstopAcknowledgementKey(TEST_POOL_ID),
    );
    expect(checkbox().props.accessibilityState).toEqual({ checked: false });
    expect(tree.root.findByProps({ testID: 'backstop-gated-content' }).props.pointerEvents).toBe(
      'none',
    );
    expect(depositBtn().props.disabled).toBe(true);
    expect(await hasAcknowledgedBackstop(TEST_POOL_ID)).toBe(false);
    await renderer.act(async () => {
      tree.unmount();
    });
  });

  it('hydrates returning users with both checkbox ticked and deposit unlocked', async () => {
    await recordBackstopAcknowledgement(TEST_POOL_ID);
    const onAcknowledge = jest.fn();

    function ReturningHarness() {
      const [parentAck, setParentAck] = useState(false);
      return (
        <BackstopDisclosure
          poolId={TEST_POOL_ID}
          onAcknowledge={(ack) => {
            onAcknowledge(ack);
            setParentAck(true);
          }}
          onAcknowledgeChange={(ack) => setParentAck(ack)}
        >
          {({ acknowledged }) => (
            <Button label="Deposit" disabled={!acknowledged || !parentAck} onPress={() => {}} />
          )}
        </BackstopDisclosure>
      );
    }

    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(async () => {
      tree = renderer.create(<ReturningHarness />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onAcknowledge).toHaveBeenCalledWith(
      expect.objectContaining({ poolId: TEST_POOL_ID, timestamp: expect.any(String) }),
    );
    expect(
      tree.root.findByProps({ testID: 'backstop-acknowledge-checkbox' }).props.accessibilityState,
    ).toEqual({ checked: true });
    expect(tree.root.findByProps({ label: 'Deposit' }).props.disabled).toBe(false);
    await renderer.act(async () => {
      tree.unmount();
    });
  });

  it('uses active theme tokens in light mode instead of hardcoded dark-mode colours', async () => {
    mockThemeColors = THEMES.light;
    mockIsDark = false;

    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(async () => {
      tree = renderer.create(<BackstopDisclosure poolId={TEST_POOL_ID} poolName="Fixed" />);
      await Promise.resolve();
    });

    const card = tree.root.findByProps({ testID: 'backstop-disclosure' });
    const title = tree.root.findByProps({ testID: 'backstop-title' });
    const sentence1 = tree.root.findByProps({ testID: 'backstop-sentence-insuring' });
    const sentence2 = tree.root.findByProps({ testID: 'backstop-sentence-loss' });
    const sentence3 = tree.root.findByProps({ testID: 'backstop-sentence-not-savings' });
    const mechanism = tree.root.findByProps({ testID: 'backstop-mechanism' });

    const flattenStyle = (style: unknown): Record<string, unknown> =>
      Array.isArray(style)
        ? Object.assign({}, ...style.filter(Boolean))
        : ((style as Record<string, unknown>) ?? {});

    expect(flattenStyle(card.props.style)).toMatchObject({
      backgroundColor: THEMES.light.surface,
      borderColor: THEMES.light.danger,
    });
    expect(flattenStyle(title.props.style)).toMatchObject({
      color: THEMES.light.danger,
    });
    expect(flattenStyle(sentence1.props.style)).toMatchObject({
      color: THEMES.light.textStrong,
    });
    expect(flattenStyle(sentence2.props.style)).toMatchObject({
      color: THEMES.light.textPrimary,
    });
    expect(flattenStyle(sentence3.props.style)).toMatchObject({
      color: THEMES.light.danger,
    });
    expect(flattenStyle(mechanism.props.style)).toMatchObject({
      color: THEMES.light.textSecondary,
    });
    await renderer.act(async () => {
      tree.unmount();
    });
  });

  it('renders a separate Backstop card on Earn with no rates beside lending pools', async () => {
    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(async () => {
      tree = renderer.create(<EarnRoute />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const backstopSection = tree.root.findByProps({ testID: 'earn-backstop-section' });
    const backstopText = collectText(backstopSection);
    expect(backstopText).toContain(BACKSTOP_DISCLOSURE_COPY.INSURING_POOL);
    expect(backstopText).toContain(BACKSTOP_DISCLOSURE_COPY.LOSS_AND_QUEUE);
    expect(backstopText).toContain(BACKSTOP_DISCLOSURE_COPY.NOT_SAVINGS_OR_DEPOSIT);
    expect(backstopText).toContain('not open in Veil yet');
    expect(backstopText).not.toMatch(/\d+%\s*APY|\b\d+(\.\d+)?%\b|\bAPY\b|\brate\b/i);
    await renderer.act(async () => {
      tree.unmount();
    });
  });
});
