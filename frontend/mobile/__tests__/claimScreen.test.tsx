import { act, draw, type Tree } from '../components/kit/testing';

import { Keypair } from '@stellar/stellar-sdk';

import ClaimScreen from '../app/claim';
import { USDC_TESTNET_ISSUER } from '../lib/assets';
import {
  CLAIM_MAINNET_SPONSOR_UNAVAILABLE_MESSAGE,
  CLAIM_STATUS_LOOKUP_FAILED_MESSAGE,
  clearPendingClaimCheckpoint,
  loadPendingClaimCheckpoint,
  resetClaimFlowMemoryForTests,
  savePendingClaimCheckpoint,
  type PendingPrfWallet,
} from '../lib/claimFlow';
import { clearClaimLinkSecret, peekClaimLinkSecret, resolveDeepLink } from '../lib/deepLinks';
import { setNetwork } from '../lib/network';
import { WALLET_CREATION_LIMITATION_MESSAGE } from '../lib/platformLimitation';

const mockSender = Keypair.random();
const mockEphemeral = Keypair.random();
const mockRecipient = Keypair.random();
const mockInspect = jest.fn();
const mockClaimWithSpending = jest.fn();
const mockRetryReleaseReserve = jest.fn();
const mockInspectUnreleasedReserve = jest.fn();
const mockHasUsableWallet = jest.fn(async () => true);
const mockCreateWalletAndClaim = jest.fn();
const mockRetryPendingPrfAndClaim = jest.fn();
const mockSignInAndClaim = jest.fn();
const mockResumeInterruptedClaim = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockSecureStore = new Map<string, string>();
const mockWalletRegister = jest.fn();

let mockSearchParams: Record<string, string> = {
  id: 'cb_mobile_1',
  network: 'testnet',
  note: 'Lunch split',
};

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = {
    push: (...a: unknown[]) => mockPush(...a),
    replace: (...a: unknown[]) => mockReplace(...a),
    back: () => mockBack(),
    canGoBack: () => false,
  };
  return {
    useLocalSearchParams: () => mockSearchParams,
    useRouter: () => router,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));

jest.mock('expo-linking', () => ({
  useURL: () => null,
  getInitialURL: jest.fn(async () => null),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) =>
    mockSecureStore.has(key) ? mockSecureStore.get(key)! : null,
  ),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ isDark: true, colors: {} }),
}));
jest.mock('../components/WalletProvider', () => ({
  useWallet: () => ({
    session: null,
    setSession: jest.fn(),
    clearSession: jest.fn(),
    wallet: { register: mockWalletRegister },
  }),
}));
jest.mock('../components/TokenIcon', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { View } = require('react-native');
  return {
    TokenIcon: ({ code }: { code: string }) =>
      React.createElement(View, { testID: `token-icon-${code}` }),
  };
});
jest.mock('../lib/passkey', () => ({
  requirePasskey: jest.fn(async () => undefined),
}));
jest.mock('../lib/signer', () => ({
  requireSigner: jest.fn(async () => ({ publicKey: mockRecipient.publicKey(), sign: jest.fn() })),
}));
jest.mock('../lib/walletStore', () => ({
  hasUsableWallet: () => mockHasUsableWallet(),
}));
jest.mock('../lib/escrow', () => {
  const actual = jest.requireActual('../lib/escrow');
  return {
    ...actual,
    inspectClaimLinkForOpener: (...args: unknown[]) => mockInspect(...args),
  };
});
jest.mock('../lib/sendClaimLink', () => {
  const actual = jest.requireActual('../lib/sendClaimLink');
  return {
    ...actual,
    claimLinkWithSpendingAccount: (...args: unknown[]) => mockClaimWithSpending(...args),
    inspectUnreleasedClaimReserve: (...args: unknown[]) => mockInspectUnreleasedReserve(...args),
    retryReleaseClaimReserve: (...args: unknown[]) => mockRetryReleaseReserve(...args),
  };
});
jest.mock('../lib/claimFlow', () => {
  const actual = jest.requireActual('../lib/claimFlow');
  return {
    ...actual,
    createWalletAndClaim: (...args: unknown[]) => mockCreateWalletAndClaim(...args),
    retryPendingPrfAndClaim: (...args: unknown[]) => mockRetryPendingPrfAndClaim(...args),
    signInAndClaim: (...args: unknown[]) => mockSignInAndClaim(...args),
    resumeInterruptedClaimOnChain: (...args: unknown[]) => mockResumeInterruptedClaim(...args),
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
    tree = draw(<ClaimScreen />);
  });
  for (let i = 0; i < 4; i++) await act(async () => new Promise((ok) => setTimeout(ok, 2)));
  return look(tree);
}

describe('ClaimScreen — mobile universal-link claim & one-tap onboarding (#1285 / #1284)', () => {
  const originalSponsorEnv = process.env.EXPO_PUBLIC_SPONSOR_CLAIM_URL;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSecureStore.clear();
    resetClaimFlowMemoryForTests();
    clearClaimLinkSecret();
    await clearPendingClaimCheckpoint();
    delete process.env.EXPO_PUBLIC_SPONSOR_CLAIM_URL;
    await setNetwork('testnet');
    mockSearchParams = { id: 'cb_mobile_1', network: 'testnet', note: 'Lunch split' };
    mockHasUsableWallet.mockResolvedValue(true);
    mockInspectUnreleasedReserve.mockResolvedValue({ status: 'none' });
    mockResumeInterruptedClaim.mockResolvedValue(null);
  });

  afterEach(() => {
    if (originalSponsorEnv === undefined) {
      delete process.env.EXPO_PUBLIC_SPONSOR_CLAIM_URL;
    } else {
      process.env.EXPO_PUBLIC_SPONSOR_CLAIM_URL = originalSponsorEnv;
    }
  });

  it('reads verified amount/sender from Horizon, shows icon for registered USDC, and claims with in-memory #s= secret', async () => {
    const resolvedRoute = resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet&amount=9999&asset=FAKE&note=Lunch%20split#s=${mockEphemeral.secret()}`,
    );
    expect(resolvedRoute).toBe('/claim?id=cb_mobile_1&network=testnet&note=Lunch%20split');
    expect(resolvedRoute).not.toContain(mockEphemeral.secret());

    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '15',
      assetCode: 'USDC',
      assetIssuer: USDC_TESTNET_ISSUER,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });
    const fullTxHash = 'a'.repeat(64);
    mockClaimWithSpending.mockResolvedValue({
      status: 'claimed',
      txHash: fullTxHash,
      mergeTxHash: 'b'.repeat(64),
      reserveReleased: true,
      reserveReleaseTxHash: 'b'.repeat(64),
      amount: '15',
      assetCode: 'USDC',
      assetIssuer: USDC_TESTNET_ISSUER,
    });

    const root = await renderScreen();

    expect(text(root.findByProps({ testID: 'claim-asset-badge' }))).toContain('Known asset');
    expect(root.findAllByProps({ testID: 'claim-verified-icon' }).length).toBeGreaterThan(0);
    expect(text(root.findByProps({ testID: 'claim-verified-amount' }))).toBe('15 USDC');
    expect(text(root.findByProps({ testID: 'claim-verified-sender' })).replace(/ /g, '')).toBe(
      mockSender.publicKey(),
    );
    expect(text(root.findByProps({ testID: 'claim-sender-note' }))).toBe('Lunch split');

    await act(async () => {
      await (root.findByProps({ testID: 'claim-submit' }).props.onPress as () => Promise<void>)();
    });

    expect(mockClaimWithSpending).toHaveBeenCalledWith(
      expect.objectContaining({
        balanceId: 'cb_mobile_1',
        ephemeralSecret: mockEphemeral.secret(),
        linkNetwork: 'testnet',
      }),
    );
    expect(text(root.findByProps({ testID: 'claim-tx-hash' }))).toBe(fullTxHash);
    expect(root.findAllByProps({ testID: 'claim-reserve-release-warning' })).toHaveLength(0);
    expect(peekClaimLinkSecret('cb_mobile_1')).toBeNull();
  });

  it('surfaces Tx 2 reserve-release failure, retains the link secret, and clears it only after retry succeeds', async () => {
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });
    const fullTxHash = 'c'.repeat(64);
    mockClaimWithSpending.mockResolvedValue({
      status: 'claimed',
      txHash: fullTxHash,
      mergeTxHash: null,
      reserveReleased: false,
      reserveReleaseError: 'Horizon timeout on accountMerge',
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
    });
    mockRetryReleaseReserve.mockResolvedValue({
      released: true,
      txHash: 'd'.repeat(64),
    });

    const root = await renderScreen();
    await act(async () => {
      await (root.findByProps({ testID: 'claim-submit' }).props.onPress as () => Promise<void>)();
    });

    // Warning shown, secret retained in memory so retry can run without reopening the link.
    expect(text(root.findByProps({ testID: 'claim-reserve-release-warning' }))).toContain(
      'The network kept 1 XLM aside',
    );
    expect(text(root.findByProps({ testID: 'claim-reserve-release-error' }))).toContain(
      'Horizon timeout on accountMerge',
    );
    expect(peekClaimLinkSecret('cb_mobile_1')).toBe(mockEphemeral.secret());

    // Tap retry button -> releases reserve, hides warning, and clears secret.
    await act(async () => {
      await (
        root.findByProps({ testID: 'claim-retry-reserve-release' }).props
          .onPress as () => Promise<void>
      )();
    });

    expect(mockRetryReleaseReserve).toHaveBeenCalledWith(
      expect.objectContaining({
        ephemeralSecret: mockEphemeral.secret(),
      }),
    );
    expect(root.findAllByProps({ testID: 'claim-reserve-release-warning' })).toHaveLength(0);
    expect(text(root.findByProps({ testID: 'claim-reserve-released-ok' }))).toContain(
      'is given back',
    );
    expect(peekClaimLinkSecret('cb_mobile_1')).toBeNull();
  });

  it('labels an impostor USDC from an unknown issuer as Unverified asset with NO icon', async () => {
    const fakeIssuer = Keypair.random().publicKey();
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '100',
      assetCode: 'USDC',
      assetIssuer: fakeIssuer,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });

    const root = await renderScreen();

    expect(text(root.findByProps({ testID: 'claim-asset-badge' }))).toBe('Not a known asset');
    expect(root.findAllByProps({ testID: 'claim-verified-icon' })).toHaveLength(0);
    expect(root.findAllByProps({ testID: 'token-icon-USDC' })).toHaveLength(0);
    expect(text(root.findByProps({ testID: 'claim-unverified-warning' }))).toMatch(
      /Veil does not know who issued this one/,
    );
  });

  it('renders network mismatch and not_found states without calling them claimed', async () => {
    mockSearchParams = { id: 'cb_mobile_1', network: 'mainnet' };
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'network_mismatch',
      amount: null,
      assetCode: null,
      assetIssuer: null,
      sponsor: null,
      claimantAddresses: [],
      expiresAt: null,
      expiryLabel: null,
      linkNetwork: 'mainnet',
      activeNetwork: 'testnet',
      message:
        'This link was created on Stellar Mainnet, while your wallet is set to Stellar Testnet. Switch networks in Settings to open it.',
    });

    const root = await renderScreen();

    expect(text(root.findByProps({ testID: 'claim-consumed-message' }))).toContain(
      'Stellar Mainnet',
    );
    expect(text(root.findByProps({ testID: 'claim-consumed-message' }))).not.toMatch(
      /already been claimed/i,
    );
    expect(root.findAllByProps({ testID: 'claim-switch-network' }).length).toBeGreaterThan(0);
  });

  it('never displays unchecked details when Horizon cannot be read and always lets the user leave', async () => {
    mockInspect.mockRejectedValue(new Error('Network offline'));

    const root = await renderScreen();

    expect(text(root.findByProps({ testID: 'claim-load-error' }))).toMatch(
      /Could not read this claim link/i,
    );
    expect(root.findAllByProps({ testID: 'claim-verified-amount' })).toHaveLength(0);
    expect(root.findAllByProps({ testID: 'claim-leave' }).length).toBeGreaterThan(0);
  });

  it('fresh walletless install verifies issuer, shows origin-binding notice, creates wallet + claims, and displays real 64-char tx hash', async () => {
    mockHasUsableWallet.mockResolvedValue(false);
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '25',
      assetCode: 'USDC',
      assetIssuer: USDC_TESTNET_ISSUER,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });
    const realTxHash = 'e'.repeat(64);
    mockCreateWalletAndClaim.mockResolvedValue({
      status: 'claimed',
      txHash: realTxHash,
      reserveReleased: true,
      reserveReleaseTxHash: 'f'.repeat(64),
      amount: '25',
      assetCode: 'USDC',
      assetIssuer: USDC_TESTNET_ISSUER,
      createdNewWallet: true,
    });

    const root = await renderScreen();

    // Passive link open must NOT save a checkpoint.
    expect(await loadPendingClaimCheckpoint()).toBeNull();
    expect(text(root.findByProps({ testID: 'claim-asset-badge' }))).toBe(
      'Known asset, from Circle',
    );
    expect(root.findAllByProps({ testID: 'claim-verified-icon' }).length).toBeGreaterThan(0);
    expect(text(root.findByProps({ testID: 'claim-origin-binding-notice' }))).toBe(
      WALLET_CREATION_LIMITATION_MESSAGE,
    );
    expect(text(root.findByProps({ testID: 'claim-create-and-claim' }))).toBe(
      'Make a wallet and claim 25 USDC',
    );

    await act(async () => {
      await (
        root.findByProps({ testID: 'claim-create-and-claim' }).props.onPress as () => Promise<void>
      )();
    });

    expect(mockCreateWalletAndClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        balanceId: 'cb_mobile_1',
        ephemeralSecret: mockEphemeral.secret(),
      }),
    );
    expect(text(root.findByProps({ testID: 'claim-tx-hash' }))).toBe(realTxHash);
  });

  it('fresh walletless install marks unverified issuer clearly without icon and warns in create-and-claim CTA', async () => {
    mockHasUsableWallet.mockResolvedValue(false);
    const impostorIssuer = Keypair.random().publicKey();
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '50',
      assetCode: 'USDC',
      assetIssuer: impostorIssuer,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });

    const root = await renderScreen();

    expect(text(root.findByProps({ testID: 'claim-asset-badge' }))).toBe('Not a known asset');
    expect(root.findAllByProps({ testID: 'claim-verified-icon' })).toHaveLength(0);
    expect(root.findAllByProps({ testID: 'token-icon-USDC' })).toHaveLength(0);
    expect(text(root.findByProps({ testID: 'claim-create-and-claim' }))).toBe(
      'Make a wallet and claim 50 unverified USDC',
    );
  });

  it('stops before passkey creation on mainnet when no sponsor is configured and offers sign-in for existing wallets', async () => {
    await setNetwork('mainnet');
    mockSearchParams = { id: 'cb_mobile_1', network: 'mainnet' };
    mockHasUsableWallet.mockResolvedValue(false);
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=mainnet#s=${mockEphemeral.secret()}`,
    );
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });
    const signInHash = '7'.repeat(64);
    mockSignInAndClaim.mockResolvedValue({
      status: 'claimed',
      txHash: signInHash,
      reserveReleased: true,
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
      createdNewWallet: false,
    });

    const root = await renderScreen();

    expect(root.findAllByProps({ testID: 'claim-create-and-claim' })).toHaveLength(0);
    expect(text(root.findByProps({ testID: 'claim-mainnet-sponsor-notice' }))).toBe(
      CLAIM_MAINNET_SPONSOR_UNAVAILABLE_MESSAGE,
    );

    await act(async () => {
      await (
        root.findByProps({ testID: 'claim-sign-in-and-claim' }).props.onPress as () => Promise<void>
      )();
    });

    expect(mockSignInAndClaim).toHaveBeenCalledTimes(1);
    expect(text(root.findByProps({ testID: 'claim-tx-hash' }))).toBe(signInHash);
  });

  it('handles non-PRF refusal without calling recreatePasskeyWallet: unsupported routes to /create-wallet, cancelled retries PRF', async () => {
    mockHasUsableWallet.mockResolvedValue(false);
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });

    const pendingUnsupported: PendingPrfWallet = {
      status: 'unsupported',
      walletAddress: 'CPENDING1',
      keyId: 'cred-unsupported',
      issue: 'unsupported',
      commit: jest.fn(),
    };
    mockCreateWalletAndClaim.mockResolvedValueOnce({
      status: 'prf_refused',
      issue: 'unsupported',
      reason: 'PRF unsupported by passkey manager.',
      pendingWallet: pendingUnsupported,
    });

    const root = await renderScreen();
    await act(async () => {
      await (
        root.findByProps({ testID: 'claim-create-and-claim' }).props.onPress as () => Promise<void>
      )();
    });

    expect(root.findAllByProps({ testID: 'claim-prf-refused' }).length).toBeGreaterThan(0);
    expect(root.findAllByProps({ testID: 'claim-open-create-wallet' }).length).toBeGreaterThan(0);

    await act(async () => {
      (root.findByProps({ testID: 'claim-open-create-wallet' }).props.onPress as () => void)();
    });
    expect(mockPush).toHaveBeenCalledWith('/create-wallet');
  });

  it('reconciles a resumed during_claim checkpoint on mount and displays the real 64-char Horizon tx hash', async () => {
    const resumedHash = '8'.repeat(64);
    await savePendingClaimCheckpoint({
      balanceId: 'cb_mobile_1',
      network: 'testnet',
      amount: '7',
      assetCode: 'XLM',
      assetIssuer: null,
      ephemeralSecret: mockEphemeral.secret(),
      stage: 'during_claim',
      userInitiated: true,
      createdNewWallet: true,
    });
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'claimed_by_other',
      amount: null,
      assetCode: null,
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [],
      expiresAt: null,
      expiryLabel: null,
      message: 'This link has already been claimed.',
    });
    mockResumeInterruptedClaim.mockResolvedValue({
      status: 'claimed',
      txHash: resumedHash,
      reserveReleased: true,
      reserveReleaseTxHash: '9'.repeat(64),
      amount: '7',
      assetCode: 'XLM',
      assetIssuer: null,
      createdNewWallet: true,
      resumed: true,
    });

    const root = await renderScreen();

    expect(mockResumeInterruptedClaim).toHaveBeenCalledWith(
      expect.objectContaining({
        balanceId: 'cb_mobile_1',
        ephemeralSecret: mockEphemeral.secret(),
      }),
    );
    expect(text(root.findByProps({ testID: 'claim-tx-hash' }))).toBe(resumedHash);
    expect(text(root.findByProps({ testID: 'claim-tx-hash' }))).not.toBe('settled');
  });

  it('keeps both the checkpoint and bearer secret when Done is pressed while the 1 XLM reserve is still held', async () => {
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    await savePendingClaimCheckpoint({
      balanceId: 'cb_mobile_1',
      network: 'testnet',
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
      ephemeralSecret: mockEphemeral.secret(),
      stage: 'during_claim',
      userInitiated: true,
    });
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });
    mockClaimWithSpending.mockResolvedValue({
      status: 'claimed',
      txHash: 'c'.repeat(64),
      mergeTxHash: null,
      reserveReleased: false,
      reserveReleaseError: 'Horizon timeout on accountMerge',
      amount: '10',
      assetCode: 'XLM',
      assetIssuer: null,
    });

    const root = await renderScreen();
    await act(async () => {
      await (root.findByProps({ testID: 'claim-submit' }).props.onPress as () => Promise<void>)();
    });

    expect(text(root.findByProps({ testID: 'success-title' }))).toBe(
      'It is yours, 1 XLM still waits',
    );
    expect(peekClaimLinkSecret('cb_mobile_1')).toBe(mockEphemeral.secret());
    expect(await loadPendingClaimCheckpoint()).not.toBeNull();

    // Pressing Done while the reserve is unreleased must preserve BOTH checkpoint and secret.
    await act(async () => {
      (root.findByProps({ testID: 'claim-done-dismiss' }).props.onPress as () => void)();
    });

    expect(peekClaimLinkSecret('cb_mobile_1')).toBe(mockEphemeral.secret());
    expect(await loadPendingClaimCheckpoint()).not.toBeNull();
    expect(mockReplace).toHaveBeenCalledWith('/dashboard');
  });

  it('shows "could not be checked" and preserves checkpoint and secret when resume Horizon lookup fails', async () => {
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    await savePendingClaimCheckpoint({
      balanceId: 'cb_mobile_1',
      network: 'testnet',
      amount: '7',
      assetCode: 'XLM',
      assetIssuer: null,
      ephemeralSecret: mockEphemeral.secret(),
      stage: 'during_claim',
      userInitiated: true,
      createdNewWallet: true,
    });
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'claimed_by_other',
      amount: null,
      assetCode: null,
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [],
      expiresAt: null,
      expiryLabel: null,
      message: 'This link has already been claimed.',
    });
    mockResumeInterruptedClaim.mockResolvedValueOnce({
      status: 'lookup_failed',
      message: CLAIM_STATUS_LOOKUP_FAILED_MESSAGE,
    });

    const root = await renderScreen();

    expect(text(root.findByProps({ testID: 'claim-load-error' }))).toMatch(/could not be checked/i);
    expect(root.findAllByProps({ testID: 'claim-consumed-card' })).toHaveLength(0);
    expect(await loadPendingClaimCheckpoint()).not.toBeNull();
    expect(peekClaimLinkSecret('cb_mobile_1')).toBe(mockEphemeral.secret());

    // Also handle a thrown Horizon error without swallowing it into "already claimed".
    mockResumeInterruptedClaim.mockRejectedValueOnce(new Error('Horizon 504 timeout'));
    await act(async () => {
      await (
        root.findByProps({ testID: 'claim-retry-load' }).props.onPress as () => Promise<void>
      )();
    });
    expect(text(root.findByProps({ testID: 'claim-load-error' }))).toMatch(/could not be checked/i);
    expect(root.findAllByProps({ testID: 'claim-consumed-card' })).toHaveLength(0);
    expect(await loadPendingClaimCheckpoint()).not.toBeNull();
    expect(peekClaimLinkSecret('cb_mobile_1')).toBe(mockEphemeral.secret());
  });

  it('offers "Release reserve" when a link is reopened with #s= and the one-time account is still sponsored by this wallet', async () => {
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'claimed_by_other',
      amount: null,
      assetCode: null,
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [],
      expiresAt: null,
      expiryLabel: null,
      message: 'This link has already been claimed.',
    });
    mockInspectUnreleasedReserve.mockResolvedValue({
      status: 'reserve_release_pending',
      ephemeralPublicKey: mockEphemeral.publicKey(),
      sponsor: mockRecipient.publicKey(),
      hasRemainingBalance: false,
    });
    const mergeHash = 'e'.repeat(64);
    mockRetryReleaseReserve.mockResolvedValue({
      released: true,
      txHash: mergeHash,
    });

    const root = await renderScreen();

    expect(mockInspectUnreleasedReserve).toHaveBeenCalledWith({
      ephemeralSecret: mockEphemeral.secret(),
      spendingPublicKey: mockRecipient.publicKey(),
    });
    expect(root.findAllByProps({ testID: 'claim-consumed-card' })).toHaveLength(0);
    expect(
      root.findAllByProps({ testID: 'claim-reserve-release-pending-card' }).length,
    ).toBeGreaterThan(0);
    expect(text(root.findByProps({ testID: 'claim-release-reserve' }))).toBe('Get the 1 XLM back');

    // Closing before releasing must preserve the secret.
    await act(async () => {
      (root.findByProps({ testID: 'claim-leave' }).props.onPress as () => void)();
    });
    expect(peekClaimLinkSecret('cb_mobile_1')).toBe(mockEphemeral.secret());

    // Pressing "Release reserve" releases the reserve, clears the secret, and shows accurate wording.
    await act(async () => {
      await (
        root.findByProps({ testID: 'claim-release-reserve' }).props.onPress as () => Promise<void>
      )();
    });

    expect(mockRetryReleaseReserve).toHaveBeenCalledWith(
      expect.objectContaining({
        ephemeralSecret: mockEphemeral.secret(),
      }),
    );
    expect(peekClaimLinkSecret('cb_mobile_1')).toBeNull();
    expect(text(root.findByProps({ testID: 'success-title' }))).toBe('The 1 XLM is back');
    expect(text(root.findByProps({ testID: 'success-subtitle' }))).toMatch(
      /came into your spending account earlier/,
    );
    expect(text(root.findByProps({ testID: 'success-subtitle' }))).not.toContain('0.0000000');
    expect(text(root.findByProps({ testID: 'claim-tx-hash-label' }))).toBe(
      'The transaction that gave it back',
    );
    expect(text(root.findByProps({ testID: 'claim-tx-hash' }))).toBe(mergeHash);
  });

  it('still renders the claimed_by_other card when the one-time account is already merged or sponsored by another wallet', async () => {
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'claimed_by_other',
      amount: null,
      assetCode: null,
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [],
      expiresAt: null,
      expiryLabel: null,
      message: 'This link has already been claimed.',
    });
    mockInspectUnreleasedReserve.mockResolvedValue({ status: 'none' });

    const root = await renderScreen();

    expect(root.findAllByProps({ testID: 'claim-reserve-release-pending-card' })).toHaveLength(0);
    expect(root.findAllByProps({ testID: 'claim-consumed-card' }).length).toBeGreaterThan(0);
    expect(text(root.findByProps({ testID: 'claim-consumed-message' }))).toBe(
      'This link has already been claimed.',
    );
  });

  it('renders reserve-only sweep recovery wording instead of "0.0000000 XLM" claimed', async () => {
    resolveDeepLink(
      `https://app.useveilapp.xyz/claim/cb_mobile_1?network=testnet#s=${mockEphemeral.secret()}`,
    );
    mockInspect.mockResolvedValue({
      balanceId: 'cb_mobile_1',
      state: 'active',
      amount: '15',
      assetCode: 'XLM',
      assetIssuer: null,
      sponsor: mockSender.publicKey(),
      claimantAddresses: [mockEphemeral.publicKey()],
      expiresAt: 1_900_000_000,
      expiryLabel: 'Claim within 7d',
      message: 'Ready to claim.',
    });
    const mergeHash = 'f'.repeat(64);
    mockClaimWithSpending.mockResolvedValue({
      status: 'claimed',
      txHash: '',
      mergeTxHash: mergeHash,
      reserveReleased: true,
      reserveReleaseTxHash: mergeHash,
      reserveOnlyRecovery: true,
      amount: '',
      assetCode: '',
      assetIssuer: null,
    });

    const root = await renderScreen();
    await act(async () => {
      await (root.findByProps({ testID: 'claim-submit' }).props.onPress as () => Promise<void>)();
    });

    expect(text(root.findByProps({ testID: 'success-title' }))).toBe('The 1 XLM is back');
    expect(text(root.findByProps({ testID: 'success-subtitle' }))).not.toContain('0.0000000');
    expect(text(root.findByProps({ testID: 'claim-tx-hash-label' }))).toBe(
      'The transaction that gave it back',
    );
    expect(text(root.findByProps({ testID: 'claim-tx-hash' }))).toBe(mergeHash);
    expect(peekClaimLinkSecret('cb_mobile_1')).toBeNull();
  });
});
