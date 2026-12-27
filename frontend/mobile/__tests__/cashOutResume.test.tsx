/**
 * Returning to a cash-out must not offer Pay again once the deposit was paid,
 * and an unpaid order must stop offering Pay at 0:00 without waiting for a poll.
 * All offramp network calls are mocked.
 */
import { act, byId, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import { Keyboard } from 'react-native';

import CashOutScreen from '../app/cash-out';
import * as offramp from '../lib/offramp';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  const router = { back: jest.fn(), canGoBack: () => true, push: jest.fn(), replace: jest.fn() };
  return { useRouter: () => router, useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardEvents: { addListener: () => ({ remove: () => undefined }) }, useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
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
const mockLog: { order: Record<string, unknown> | null } = { order: null };
jest.mock('../lib/nairaOrders', () => ({
  ...jest.requireActual('../lib/nairaOrders'),
  getNairaOrder: async () => mockLog.order,
  saveNairaOrder: jest.fn(async () => null),
  updateNairaOrder: (...args: unknown[]) => mockUpdate(...args),
}));
const mockUpdate = jest.fn(async (..._: unknown[]) => null);
const mockFee = jest.fn();
const mockPay = jest.fn();
const mockSettle = jest.fn();
const mockOnLedger = jest.fn();
jest.mock('../services/orderPay', () => ({
  NotEnoughToSend: class extends Error {
    available = 0;
    requested = 0;
  },
  previewSpendFee: (...args: unknown[]) => mockFee(...args),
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

const typeAmount = (tree: Tree, amount: string) => [...amount].forEach((key) => press(tree, `key-${key}`));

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
  mockLog.order = null;
  mockFee.mockReset().mockResolvedValue(null);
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
    expect(allText(tree)).toContain('Your USDC is sent. The naira go to the bank next.');

    await unmount(tree);
  });

  it('takes the way to pay away at 0:00 for an unpaid resumed order and offers a new one', async () => {
    const tenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
    mockGetOrderStatus.mockResolvedValue(liveOrder(tenMinutesAgo));

    const tree = await renderScreen();

    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
    expect(byId(tree, 'cash-out-expired')).toBeTruthy();
    // The clock of the phone ended it, not an answer: nothing is said about what came in.
    expect(allText(tree)).toContain('Nothing left this wallet. If you paid from another wallet, wait: Veil keeps asking.');
    expect(allText(tree)).not.toContain('No USDC came in');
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
    expect(allText(tree)).toContain('If you have sent the USDC, do not send it again.');
    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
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
    expect(allText(tree)).toContain('You can close the app. Veil asks again when you come back.');
    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
    expect(byId(tree, 'cash-out-home')).toBeTruthy();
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

describe('an order that the page cannot vouch for', () => {
  const old = () => liveOrder(new Date(Date.now() - 11 * 60 * 1000).toISOString());

  it('says that there is one while nobody answers, offers no blank form, and shows it as soon as it can', async () => {
    jest.useFakeTimers();
    try {
      mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't', payHash: 'h' });
      mockGetOrderStatus.mockRejectedValueOnce(new Error('network down'));
      mockGetOrderStatus.mockResolvedValue(old());
      const tree = await renderScreen();
      expect(byId(tree, 'cash-out-form')).toBeUndefined();
      expect(byId(tree, 'cash-out-earlier')).toBeTruthy();
      expect(allText(tree)).toContain('Veil cannot ask how it stands just now, and keeps trying.');
      await act(async () => {
        jest.advanceTimersByTime(6000);
      });
      await flush();
      expect(allText(tree)).toContain('Your USDC is sent.');
      await unmount(tree);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a new one may be started while nobody answers about the old one, unless its payment is in doubt', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't' });
    mockGetOrderStatus.mockRejectedValue(new Error('network down'));
    mockSettle.mockResolvedValue({ is: 'not-yet', orderId: 'ofr_test_order', hash: 'tx_lost' });
    const tree = await renderScreen();
    press(tree, 'cash-out-new');
    await flush();
    expect(byId(tree, 'cash-out-form')).toBeUndefined();
    expect(allText(tree)).toContain('A payment for it was sent, and nobody has confirmed it yet.');
    mockSettle.mockResolvedValue({ is: 'went-through', orderId: 'ofr_test_order', hash: 'tx_lost' });
    press(tree, 'cash-out-new');
    await flush();
    // Its payment is written down with it before the page lets go of it.
    expect(mockUpdate).toHaveBeenCalledWith('cashout', 'ofr_test_order', { txHash: 'tx_lost' });
    expect(byId(tree, 'cash-out-form')).toBeTruthy();
    await unmount(tree);
  });

  it('makes nothing of a word that nobody knows, and lets the person begin anew', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't' });
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status: 'a new word' });
    const tree = await renderScreen();
    expect(byId(tree, 'cash-out-pay')).toBeUndefined();
    expect(allText(tree)).toContain('Not clear yet');
    expect(allText(tree)).not.toMatch(/under way|On its way/);
    expect(byId(tree, 'cash-out-new')).toBeTruthy();
    await unmount(tree);
  });

  it('keeps the last word when an answer has none', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't' });
    mockGetOrderStatus.mockResolvedValueOnce({ ...liveOrder(new Date().toISOString()), status: 'processing: in bank queue' });
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status: undefined });
    const tree = await renderScreen();
    expect(allText(tree)).toContain('Your USDC is there.');
    await unmount(tree);
  });

  it('a paid order that goes on for longer than ten minutes does not hold back the next one', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't', payHash: 'h' });
    mockGetOrderStatus.mockResolvedValue({ ...old(), status: 'processing' });
    const tree = await renderScreen();
    expect(allText(tree)).toContain('On its way');
    press(tree, 'cash-out-new');
    expect(byId(tree, 'cash-out-form')).toBeTruthy();
    await unmount(tree);
  });

  it('does not say that nothing left while the passkey is asked for, and gives the payment its last moment', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't' });
    const made = Date.now() - 598_500;
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date(made).toISOString()));
    const tree = await renderScreen();
    let answer: (paid: object) => void = () => undefined;
    mockPay.mockReturnValue(new Promise((ok) => (answer = ok)));
    press(tree, 'cash-out-pay');
    await act(async () => new Promise((ok) => setTimeout(ok, 2500)));
    expect(mockPay).toHaveBeenCalledWith(expect.objectContaining({ before: made + 600_000 }));
    expect(byId(tree, 'cash-out-expired')).toBeUndefined();
    answer({ is: 'went-through', hash: 'tx' });
    await flush();
    expect(allText(tree)).toContain('Your USDC is sent.');
    await unmount(tree);
  });

  it('says what the network takes before the order is made', async () => {
    mockActiveOrder.mockResolvedValue(null);
    (offramp.verifyBankAccount as jest.Mock).mockResolvedValue({ bankCode: '001', bankName: 'Test Bank', accountNumber: '0000000001', accountName: 'Sample One' });
    const tree = await renderScreen();
    typeAmount(tree, '1000');
    press(tree, 'cash-out-continue');
    await act(async () => {
      tree.root.findAll((node) => typeof node.props?.onPick === 'function')[0].props.onPick('001:0000000001');
    });
    await flush();
    press(tree, 'cash-out-to-review');
    expect(allText(tree)).toContain('Usually less than 0.02 XLM');
    expect(allText(tree)).toContain('The network fee is about 0.1 XLM more the first time you use this wallet');
    await unmount(tree);
  });

  it('asks with the same key for the same order, and with a new one when something changed', async () => {
    mockActiveOrder.mockResolvedValue(null);
    const create = (offramp.createOrder as jest.Mock).mockReset().mockRejectedValue(new (offramp.OfframpTimeout as never as new () => Error)());
    (offramp.verifyBankAccount as jest.Mock).mockResolvedValue({ bankCode: '001', bankName: 'Test Bank', accountNumber: '0000000001', accountName: 'Sample One' });
    const tree = await renderScreen();
    typeAmount(tree, '1000');
    press(tree, 'cash-out-continue');
    await act(async () => {
      tree.root.findAll((node) => typeof node.props?.onPick === 'function')[0].props.onPick('001:0000000001');
    });
    await flush();
    const make = async () => {
      press(tree, 'cash-out-create');
      await flush();
    };
    press(tree, 'cash-out-to-review');
    await make();
    expect(allText(tree)).toContain('Nothing is paid. Press the button again: it goes on with the same order.');
    await make();
    const key = (call: number) => create.mock.calls[call][0].idempotencyKey;
    expect(key(1)).toBe(key(0));
    press(tree, 'head-back');
    press(tree, 'head-back');
    typeAmount(tree, '0');
    press(tree, 'cash-out-continue');
    press(tree, 'cash-out-to-review');
    await make();
    expect(create.mock.calls[2][0].amountNGN).toBe(10000);
    expect(key(2)).not.toBe(key(0));
    // An order that was made at the first try has less than ten minutes left. The server says how much.
    create.mockResolvedValue({ id: 'ofr_test_order', walletAddress: 'GX', coin: 'usdc', amountStableCoin: 5, amountNGN: 7500, rate: 1500, status: 'initiated', replayed: true });
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date(Date.now() - 300_000).toISOString()));
    await make();
    await act(async () => new Promise((ok) => setTimeout(ok, 5)));
    expect(allText(tree)).toMatch(/(4:5\d|5:00) left/);
    await unmount(tree);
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
    typeAmount(tree, '1000');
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

  const paidOrder = () => mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't', payHash: 'h' });
  const goesOn = (status: string) => {
    mockGetOrderStatus.mockResolvedValueOnce(liveOrder(new Date().toISOString()));
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status });
  };

  it('turns teal when the naira are in the account, and the receipt says when and what the fee was', async () => {
    paidOrder();
    mockLog.order = { kind: 'cashout', orderId: 'ofr_test_order', veilFee: 0.0924112, bankName: 'Test Bank', txHash: 'h' };
    goesOn('settled');
    const tree = await renderScreen();
    const words = allText(tree);
    expect(words).toContain('It is paid out');
    expect(words).toContain('₦7,500');
    expect(words).toContain('Veil fee 0.10 USDC');
    expect(words).toContain('Test Bank');
    expect(words).toMatch(/When Today, \d/);
    expect(offramp.forgetActiveOrder).toHaveBeenCalled();
    await unmount(tree);
  });

  it('says "Known since" about an end that came while nobody asked', async () => {
    paidOrder();
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status: 'settled' });
    const tree = await renderScreen();
    expect(allText(tree)).toMatch(/Known since Today/);
    expect(allText(tree)).toContain('₦7,500');
    await unmount(tree);
  });

  it.each([
    ['disbursed', 'On its way to the bank', 'Veil does not know yet that the naira are in the account.'],
    ['Settled in treasury', 'On its way to the bank', 'Veil does not know yet'],
    ['refund_pending', 'On its way back', 'Your USDC is being sent back.'],
    ['cancel_requested', 'Being cancelled', 'Your USDC is not back yet.'],
    ['failed', 'The payout failed', 'Veil does not know yet what became of it, and keeps asking.'],
  ])('"%s" is not told as done: the page goes on asking and keeps the order', async (status, heading, words) => {
    jest.useFakeTimers();
    try {
      paidOrder();
      goesOn(status);
      const tree = await renderScreen();
      expect(allText(tree)).toContain(heading);
      expect(allText(tree)).toContain(words);
      expect(allText(tree)).not.toMatch(/paid out|It came back|was sent back/i);
      expect(byId(tree, 'cash-out-done')).toBeUndefined();
      expect(byId(tree, 'cash-out-pay')).toBeUndefined();
      expect(offramp.forgetActiveOrder).not.toHaveBeenCalled();
      const asked = mockGetOrderStatus.mock.calls.length;
      await act(async () => {
        jest.advanceTimersByTime(6000);
      });
      await flush();
      expect(mockGetOrderStatus.mock.calls.length).toBeGreaterThan(asked);
      // Nobody has to wait for a last word that may never come.
      press(tree, 'cash-out-new');
      expect(byId(tree, 'cash-out-form')).toBeTruthy();
      await unmount(tree);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a refund that has begun is told again after the app was closed, and as done when it is', async () => {
    paidOrder();
    mockGetOrderStatus.mockResolvedValueOnce({ ...liveOrder(new Date().toISOString()), status: 'refund_pending' });
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status: 'refunded (failed)' });
    const tree = await renderScreen();
    expect(allText(tree)).toContain('It came back');
    expect(allText(tree)).toContain('Your USDC was sent back to your spending account.');
    await unmount(tree);
  });

  it('an order that nobody paid is over when its time is', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't' });
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status: 'expired (timeout)' });
    const tree = await renderScreen();
    expect(allText(tree)).toContain('No USDC came in time, so no naira were paid.');
    await unmount(tree);
  });

  it('is not over while a payment for it is out without an answer', async () => {
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't' });
    mockSettle.mockResolvedValue({ is: 'not-yet', orderId: 'ofr_test_order', hash: 'tx_lost' });
    mockGetOrderStatus.mockResolvedValue({ ...liveOrder(new Date().toISOString()), status: 'expired (timeout)' });
    const tree = await renderScreen();
    expect(byId(tree, 'cash-out-done')).toBeUndefined();
    expect(offramp.forgetActiveOrder).not.toHaveBeenCalled();
    await unmount(tree);
  });

  it('shows the Veil fee beside the button, and that fee is the one that is signed', async () => {
    const fee = { amount: '0.0250000', assetCode: 'USDC', assetIssuer: 'I', destination: 'D' };
    let answer: (f: unknown) => void = () => undefined;
    mockFee.mockReturnValue(new Promise((ok) => (answer = ok)));
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 't' });
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date().toISOString()));
    const tree = await renderScreen();
    expect(disabled(tree, 'cash-out-pay')).toBe(true);
    answer(fee);
    await flush();
    expect(mockFee).toHaveBeenCalledWith(expect.objectContaining({ amount: '5' }));
    expect(allText(tree)).toContain('Veil fee 0.03 USDC');
    mockPay.mockResolvedValue({ is: 'went-through', hash: 'tx', fee: '0.0250000' });
    press(tree, 'cash-out-pay');
    await flush();
    expect(mockPay).toHaveBeenCalledWith(expect.objectContaining({ amount: '5', veilFee: fee }));
    await unmount(tree);
  });

  it('says first what it costs, on Veil\u2019s own keys, and closes the keyboard at the tenth digit', async () => {
    mockActiveOrder.mockResolvedValue(null);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('../lib/holdings').loadHoldings as jest.Mock).mockResolvedValueOnce([{ code: 'USDC', balance: '120.5' }]);
    const tree = await renderScreen();
    typeAmount(tree, '7500');
    const words = wordsOf(tree);
    expect(words).toContain('Into the bank');
    expect(words).toContain('₦7,500');
    expect(words.indexOf('You send, about')).toBeLessThan(words.indexOf('In this wallet'));
    expect(words[words.indexOf('You send, about') + 1]).toBe('5.00 USDC');
    press(tree, 'cash-out-continue');
    const close = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
    const type = (digits: string) => act(() => byId(tree, 'cash-out-account')!.props.onChangeText(digits));
    type('000000000');
    expect(close).not.toHaveBeenCalled();
    type('0000000001');
    expect(close).toHaveBeenCalledTimes(1);
    close.mockRestore();
    await unmount(tree);
  });
});
