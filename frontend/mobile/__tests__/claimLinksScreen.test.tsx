import AsyncStorage from '@react-native-async-storage/async-storage';
import { Keypair } from '@stellar/stellar-sdk';

import { act, draw, type Tree } from '../components/kit/testing';

import ClaimLinksScreen from '../app/claim-links';

const mockSender = Keypair.random();
const mockSigner = {
  publicKey: mockSender.publicKey(),
  sign: jest.fn(),
};
const mockRequireSigner = jest.fn(async () => mockSigner);
const mockFetchSummary = jest.fn();
const mockReclaimSafely = jest.fn();

const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { push: (...a: unknown[]) => mockPush(...a), back: jest.fn(), canGoBack: () => true, replace: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useNetwork', () => ({ useNetwork: () => ({ networkName: 'testnet' }) }));
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ isDark: true, colors: {} }),
}));
jest.mock('../lib/activity', () => ({
  getFeePayerAddress: jest.fn(async () => mockSender.publicKey()),
}));
jest.mock('../lib/passkey', () => ({
  requirePasskey: jest.fn(async () => undefined),
}));
jest.mock('../lib/signer', () => ({
  requireSigner: () => mockRequireSigner(),
}));
jest.mock('../lib/walletStore', () => ({
  getWalletAddress: jest.fn(async () => mockSender.publicKey()),
}));
jest.mock('../lib/escrow', () => {
  const actual = jest.requireActual('../lib/escrow');
  return {
    ...actual,
    fetchWalletTiedUpSummary: (...args: unknown[]) => mockFetchSummary(...args),
    reclaimEscrowSafely: (...args: unknown[]) => mockReclaimSafely(...args),
  };
});

/** Finds by test name: the element with the words, and what the finger would press. */
type Found = { props: Record<string, any>; words: string };
const look = (tree: Tree) => {
  const findAllByProps = ({ testID }: { testID: string }) => tree.root.findAll((n) => n.props.testID === testID && typeof n.type === 'string');
  return {
    findAllByProps,
    findByProps: ({ testID }: { testID: string }): Found => {
      const all = tree.root.findAll((n) => n.props.testID === testID);
      if (!all.length) throw new Error(`Not on the screen: ${testID}`);
      const pressed = all.filter((n) => typeof n.props.onPress === 'function').pop();
      const words: string[] = [];
      const walk = (n: unknown) => {
        if (typeof n === 'string') words.push(n);
        else for (const child of (n as { children?: unknown[] }).children ?? []) walk(child);
      };
      walk(all[all.length - 1]);
      return { props: (pressed ?? all[all.length - 1]).props, words: words.join(' ') };
    },
  };
};
const text = (found: Found): string => found.words;

async function renderScreen() {
  let tree!: Tree;
  await act(async () => {
    tree = draw(<ClaimLinksScreen />);
  });
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 2)));
  return look(tree);
}

describe('ClaimLinksScreen (#1286)', () => {
  jest.setTimeout(15_000);

  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.clearAllMocks();
  });

  it('shows tied-up reserves, offers nothing before the end, and reclaims expired links via requireSigner()', async () => {
    mockFetchSummary.mockResolvedValue({
      walletAddress: mockSender.publicKey(),
      openLinkCount: 2,
      activeLinkCount: 1,
      expiredUnreclaimedCount: 1,
      lockedReserveXlm: '2',
      reclaimableReserveXlm: '1',
      assets: [
        {
          assetKey: 'XLM:native',
          assetCode: 'XLM',
          assetIssuer: null,
          totalAmount: '30',
          reclaimableAmount: '10',
          linkCount: 2,
        },
      ],
      links: [
        {
          balanceId: 'cb_active',
          amount: '20.0000000',
          assetCode: 'XLM',
          assetIssuer: null,
          expiresAt: 1_900_000_000,
          senderExpiryLabel: 'Expires in 6d — reclaim unlocks after expiry',
          state: 'active',
          statusLabel: 'Unclaimed',
          canReclaim: false,
          reserveLockedXlm: '1',
        },
        {
          balanceId: 'cb_expired',
          amount: '10',
          assetCode: 'XLM',
          assetIssuer: null,
          expiresAt: 1_700_000_000,
          senderExpiryLabel: 'Expired 2d ago · ready to reclaim',
          state: 'expired_unreclaimed',
          statusLabel: 'Expired and not yet reclaimed',
          canReclaim: true,
          reserveLockedXlm: '1',
        },
      ],
    });

    mockReclaimSafely.mockResolvedValue({
      status: 'reclaimed',
      txHash: 'tx_123',
      sweptReserveXlm: '1',
    });

    const root = await renderScreen();

    expect(text(root.findByProps({ testID: 'claim-links-locked-reserve' }))).toContain(
      'The network keeps 2 XLM for these 2 links.',
    );
    expect(text(root.findByProps({ testID: 'claim-links-asset-XLM' }))).toBe(
      '30 XLM 10 XLM of it can come back to you now.',
    );
    // The ledger's own figure has seven places; people read "20".
    expect(text(root.findByProps({ testID: 'claim-link-row-cb_active' }))).toContain('20 XLM');

    // A link that still works belongs to whoever opens it: there is nothing to press.
    expect(root.findAllByProps({ testID: 'claim-link-reclaim-cb_active' })).toHaveLength(0);

    // Tapping the expired link reclaims principal + reserve using requireSigner().
    await act(async () => {
      await (
        root.findByProps({ testID: 'claim-link-reclaim-cb_expired' }).props.onPress as () => Promise<void>
      )();
    });
    expect(mockRequireSigner).toHaveBeenCalledTimes(1);
    expect(mockReclaimSafely).toHaveBeenCalledWith({
      signer: mockSigner,
      balanceId: 'cb_expired',
      expiresAt: 1_700_000_000,
      assetCode: 'XLM',
      assetIssuer: null,
    });
    expect(text(root.findByProps({ testID: 'claim-links-feedback' }))).toContain(
      '10 XLM is back, and the 1 XLM that was kept for the link.',
    );
  });

  it('reads created-link metadata written by Send as a link (veil_created_claim_links_v1)', async () => {
    await AsyncStorage.setItem(
      `veil_created_claim_links_v1:${mockSender.publicKey()}`,
      JSON.stringify([
        {
          balanceId: 'cb_from_send_screen',
          amount: '15',
          assetCode: 'USDC',
          assetIssuer: 'GISSUER',
          expiresAt: 1_800_000_000,
        },
      ]),
    );
    mockFetchSummary.mockResolvedValue({
      walletAddress: mockSender.publicKey(),
      openLinkCount: 0,
      activeLinkCount: 0,
      expiredUnreclaimedCount: 0,
      lockedReserveXlm: '0',
      reclaimableReserveXlm: '0',
      assets: [],
      links: [],
    });

    await renderScreen();

    expect(mockFetchSummary).toHaveBeenCalledWith(
      mockSender.publicKey(),
      expect.any(Object),
      expect.objectContaining({
        knownLinks: [
          expect.objectContaining({
            balanceId: 'cb_from_send_screen',
            amount: '15',
            assetCode: 'USDC',
          }),
        ],
      }),
    );
  });

  it('displays "Could not be checked" when history lookup fails for a consumed balance', async () => {
    mockFetchSummary.mockResolvedValue({
      walletAddress: mockSender.publicKey(),
      openLinkCount: 0,
      activeLinkCount: 0,
      expiredUnreclaimedCount: 0,
      lockedReserveXlm: '0',
      reclaimableReserveXlm: '0',
      assets: [],
      links: [
        {
          balanceId: 'cb_unknown_history',
          amount: '8',
          assetCode: 'XLM',
          assetIssuer: null,
          expiresAt: 1_700_000_000,
          senderExpiryLabel: 'Claim history could not be checked',
          state: 'status_unknown',
          statusLabel: 'Could not be checked',
          canReclaim: false,
          reserveLockedXlm: '0',
        },
      ],
    });

    const root = await renderScreen();
    expect(text(root.findByProps({ testID: 'claim-link-state-cb_unknown_history' }))).toBe(
      'Could not be checked',
    );
    expect(text(root.findByProps({ testID: 'claim-link-expiry-cb_unknown_history' }))).toContain(
      'could not be checked',
    );
  });
});
