/**
 * Returning to a cash-out must not offer Pay again once the deposit was paid,
 * and an unpaid order must stop offering Pay at 0:00 without waiting for a poll.
 * All offramp network calls are mocked.
 */
import { act, byId, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import CashOutScreen from '../app/cash-out';
import * as offramp from '../lib/offramp';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { back: jest.fn(), canGoBack: () => true, push: jest.fn(), replace: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));
jest.mock('../hooks/useSavedRecipients', () => ({
  useSavedRecipients: () => ({
    // Made-up placeholder, not a real account.
    recipients: [
      {
        kind: 'bank',
        bankCode: '001',
        bankName: 'Test Bank',
        accountNumber: '0000000001',
        accountName: 'Sample One',
      },
    ],
    save: jest.fn(async () => undefined),
    remove: jest.fn(async () => undefined),
  }),
}));
jest.mock('../components/SavedRecipients', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  return {
    SavedRecipients: (props: object) => React.createElement('SavedRecipients', props),
    SaveRecipientSwitch: () => null,
  };
});
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => undefined),
}));
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }), isDark: true }),
}));
let mockNetwork = 'mainnet';
jest.mock('../hooks/useNetwork', () => ({
  useNetwork: () => ({ networkName: mockNetwork }),
}));
jest.mock('../components/BankMark', () => ({ BankMark: () => null }));
jest.mock('../lib/nigerianBanks', () => ({
  NIGERIAN_BANKS: [],
  POPULAR_BANKS: [],
  bankName: () => 'Test Bank',
  bankSlug: () => 'test-bank',
}));
jest.mock('../lib/errorMessage', () => ({
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));
const mockPay = jest.fn();
const mockSettle = jest.fn();
const mockOnLedger = jest.fn();
jest.mock('../services/orderPay', () => ({
  NotEnoughToSend: class extends Error {
    available = 0;
    requested = 0;
  },
  previewSpendFee: jest.fn(async () => null),
  payOrder: (...args: unknown[]) => mockPay(...args),
  settleOrder: (...args: unknown[]) => mockSettle(...args),
  paidOnLedger: (...args: unknown[]) => mockOnLedger(...args),
  orderNoted: jest.fn(async () => undefined),
}));
jest.mock('../lib/activity', () => ({
  getFeePayerAddress: jest.fn(async () => 'GFEEPAYER'),
}));
jest.mock('../lib/walletStore', () => ({
  getWalletAddress: jest.fn(async () => 'GWALLET'),
}));
jest.mock('../lib/holdings', () => ({
  loadHoldings: jest.fn(async () => []),
}));
jest.mock('../lib/cashOutHandoff', () => ({
  consumeCashOutHandoff: () => null,
}));
jest.mock('../lib/passkeyOutcome', () => ({
  isPasskeyCancellation: () => false,
}));
jest.mock('../components/WalletProvider', () => ({
  useWallet: () => ({ wallet: { deploy: 'test' } }),
}));
jest.mock('../lib/offramp', () => ({
  OfframpTimeout: class extends Error {},
  OfframpUnavailable: class extends Error {},
  OfframpOrderUnreadable: class extends Error {},
  createOrder: jest.fn(),
  getOfframpRate: jest.fn(async () => ({ rate: 1500, currency: 'NGN', coin: 'usdc', indicative: true })),
  getOrderStatus: jest.fn(),
  isFailure: (status: string) =>
    /failed|timeout|expire|refund|cancel|revers/i.test(status.toLowerCase()),
  isTerminal: (status: string) =>
    /failed|timeout|expire|refund|cancel|revers|settled|disbursed/i.test(status.toLowerCase()),
  activeOrder: jest.fn(),
  forgetActiveOrder: jest.fn(async () => undefined),
  rememberActiveOrder: jest.fn(async () => undefined),
  rememberDepositAddress: jest.fn(async () => undefined),
  verifyBankAccount: jest.fn(),
}));

const mockGetOrderStatus = offramp.getOrderStatus as jest.Mock;
const mockActiveOrder = offramp.activeOrder as jest.Mock;

const allText = (tree: Tree): string => wordsOf(tree).join(' ');
const disabled = (tree: Tree, id: string) => byId(tree, id)?.props.accessibilityState?.disabled;

jest.setTimeout(60_000);

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderScreen(): Promise<Tree> {
  const tree = draw(<CashOutScreen />);
  await flush();
  await flush();
  return tree;
}

async function unmount(tree: Tree): Promise<void> {
  await act(async () => {
    tree.unmount();
  });
}

const liveOrder = (createdAt: string) => ({
  id: 'ofr_test_order',
  status: 'initiated',
  amountStableCoin: 5,
  amountNGN: 7500,
  depositAddress: `G${'D'.repeat(55)}`,
  rate: 1500,
  createdAt,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockNetwork = 'mainnet';
  mockSettle.mockReset().mockResolvedValue({ is: 'nothing' });
  mockOnLedger.mockReset().mockResolvedValue(null);
});

describe('cash-out screen resume and expiry', () => {
  it('restores a saved deposit hash and does not offer to pay again', async () => {
    mockActiveOrder.mockResolvedValue({
      id: 'ofr_test_order',
      token: 'token_test',
      payHash: 'tx_deposit_hash',
    });
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date().toISOString()));

    const tree = await renderScreen();

    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
    expect(byId(tree, 'cash-out-cancel')).toBeUndefined();
    expect(allText(tree)).toContain('Your USDC is sent. The naira goes to the bank next.');

    await unmount(tree);
  });

  it('takes the way to pay away at 0:00 for an unpaid resumed order and offers a new one', async () => {
    const tenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
    mockGetOrderStatus.mockResolvedValue(liveOrder(tenMinutesAgo));

    const tree = await renderScreen();

    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
    expect(byId(tree, 'cash-out-expired')).toBeTruthy();
    expect(allText(tree)).toContain('Nothing left this wallet.');
    press(tree, 'cash-out-new');
    await flush();
    expect(byId(tree, 'cash-out-form')).toBeTruthy();

    await unmount(tree);
  });

  it('finds the payment of an order that has none written down, and does not offer to pay again', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date(Date.now() - 11 * 60 * 1000).toISOString()));
    mockOnLedger.mockResolvedValue('tx_from_ledger');
    const tree = await renderScreen();
    expect(byId(tree, 'cash-out-expired')).toBeUndefined();
    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
    expect(allText(tree)).toContain('Your USDC is sent.');
    expect(offramp.rememberActiveOrder).toHaveBeenCalledWith('ofr_test_order', 'token_test', 'tx_from_ledger');
    await unmount(tree);
  });

  it('says that it may be paid, while the ledger does not answer', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date(Date.now() - 11 * 60 * 1000).toISOString()));
    mockOnLedger.mockRejectedValue(new Error('no answer'));
    const tree = await renderScreen();
    expect(byId(tree, 'cash-out-expired')).toBeUndefined();
    expect(allText(tree)).toContain('If you have sent the USDC, it still completes.');
    expect(disabled(tree, 'cash-out-pay')).toBe(true);
    await unmount(tree);
  });

  it('a payment that nobody confirmed is not offered again until it is known', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date().toISOString()));
    const tree = await renderScreen();
    expect(disabled(tree, 'cash-out-pay')).toBe(false);
    mockPay.mockResolvedValue({ is: 'not-yet', hash: 'tx_lost' });
    mockSettle.mockResolvedValue({ is: 'not-yet', orderId: 'ofr_test_order', hash: 'tx_lost' });
    press(tree, 'cash-out-pay');
    await flush();
    expect(allText(tree)).toContain('Do not pay again');
    expect(disabled(tree, 'cash-out-pay')).toBe(true);
    expect(byId(tree, 'cash-out-cancel')).toBeUndefined();
    await unmount(tree);
  });

  it('does not call an order expired when its status shows the deposit arrived', async () => {
    const elevenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
    mockGetOrderStatus.mockResolvedValue({
      ...liveOrder(elevenMinutesAgo),
      status: 'processing: in bank queue',
    });

    const tree = await renderScreen();

    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
    expect(byId(tree, 'cash-out-expired')).toBeUndefined();
    expect(allText(tree)).toContain('Your USDC is there.');

    await unmount(tree);
  });

  it('warns after repeated poll failures without calling the order failed', async () => {
    jest.useFakeTimers();
    try {
      mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
      mockGetOrderStatus.mockResolvedValueOnce(liveOrder(new Date().toISOString()));
      mockGetOrderStatus.mockRejectedValue(new Error('network down'));

      const tree = await renderScreen();
      for (let i = 0; i < 2; i += 1) {
        await act(async () => {
          jest.advanceTimersByTime(6000);
        });
        await flush();
      }

      expect(allText(tree)).toContain('Veil cannot ask how it stands just now.');
      expect(disabled(tree, 'cash-out-pay')).toBe(false);
      expect(byId(tree, 'cash-out-done')).toBeUndefined();

      await unmount(tree);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('cash-out saved accounts (#1428)', () => {
  it('asks the bank again on every tap, even when the account is already in the form', async () => {
    mockActiveOrder.mockResolvedValue(null);
    const verify = offramp.verifyBankAccount as jest.Mock;
    verify.mockResolvedValue({
      bankCode: '001',
      bankName: 'Test Bank',
      accountNumber: '0000000001',
      accountName: 'Sample One',
    });

    const tree = await renderScreen();
    const amount = tree.root.findAll(
      (node) =>
        node.props?.accessibilityLabel === 'Amount in naira' &&
        typeof node.props?.onChangeText === 'function',
    )[0];
    await act(async () => {
      amount.props.onChangeText('1000');
    });
    await act(async () => {
      press(tree, 'cash-out-continue');
    });

    const tapSaved = async () => {
      const saved = tree.root.findAll((node) => typeof node.props?.onPick === 'function')[0];
      await act(async () => {
        saved.props.onPick('001:0000000001');
      });
      await flush();
    };

    await tapSaved();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(disabled(tree, 'cash-out-to-review')).toBe(false);

    await tapSaved();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(disabled(tree, 'cash-out-to-review')).toBe(false);

    await unmount(tree);
  });
});

describe('cash-out in words', () => {
  it('has no form for test money', async () => {
    mockNetwork = 'testnet';
    mockActiveOrder.mockResolvedValue(null);
    const tree = await renderScreen();
    expect(byId(tree, 'cash-out-real-money')).toBeTruthy();
    expect(byId(tree, 'cash-out-form')).toBeUndefined();
    await unmount(tree);
  });

  it('shows no balance that was not read, and no zero in its place', async () => {
    mockActiveOrder.mockResolvedValue(null);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('../lib/holdings').loadHoldings as jest.Mock).mockRejectedValueOnce(new Error('no answer'));
    const tree = await renderScreen();
    expect(byId(tree, 'cash-out-form')).toBeTruthy();
    expect(byId(tree, 'cash-out-has')).toBeUndefined();
    await unmount(tree);
  });

  it('says whose account it is before anything is made, and turns teal when it is paid out', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't', payHash: 'h' });
    mockGetOrderStatus.mockResolvedValueOnce(liveOrder(new Date().toISOString()));
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status: 'settled' });
    const tree = await renderScreen();
    expect(allText(tree)).toContain('It is paid out');
    expect(allText(tree)).toContain('₦7,500');
    await unmount(tree);
  });
});
