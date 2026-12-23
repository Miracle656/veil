/**
 * Returning to a cash-out must not offer Pay again once the deposit was paid,
 * and an unpaid order must stop offering Pay at 0:00 without waiting for a poll.
 * All offramp network calls are mocked.
 */
import CashOutScreen from '../app/cash-out';
import * as offramp from '../lib/offramp';

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn() }),
}));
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
jest.mock('react-native-safe-area-context', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  return {
    SafeAreaView: ({ children }: { children: unknown }) =>
      React.createElement(React.Fragment, null, children),
  };
});
jest.mock('../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }), isDark: true }),
}));
jest.mock('../hooks/useNetwork', () => ({
  useNetwork: () => ({ networkName: 'mainnet' }),
}));
jest.mock('../components/FlowHeader', () => ({ FlowHeader: () => null }));
jest.mock('../components/BankMark', () => ({ BankMark: () => null }));
jest.mock('../components/icons', () => ({ CloseIcon: () => null, SearchIcon: () => null }));
jest.mock('../lib/nigerianBanks', () => ({
  NIGERIAN_BANKS: [],
  POPULAR_BANKS: [],
  bankName: () => 'Test Bank',
  bankSlug: () => 'test-bank',
  highlight: (name: string) => [{ text: name, hit: false }],
}));
jest.mock('../lib/errorMessage', () => ({
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));
jest.mock('../lib/spendAsset', () => ({
  NotEnoughToSend: class extends Error {
    available = 0;
    requested = 0;
  },
  previewSpendFee: jest.fn(async () => null),
  spendAsset: jest.fn(),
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

type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[];
};
type Tree = {
  root: {
    findAll: (predicate: (node: Instance) => boolean) => Instance[];
  };
  unmount: () => void;
};
type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void> | void;
  create: (el: unknown) => Tree;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

const mockGetOrderStatus = offramp.getOrderStatus as jest.Mock;
const mockActiveOrder = offramp.activeOrder as jest.Mock;

function textOf(node: Instance | string): string {
  if (typeof node === 'string') return node;
  return (node.children || []).map(textOf).join('');
}

function buttons(tree: Tree): Instance[] {
  return tree.root.findAll(
    (node) => node.props?.accessibilityRole === 'button' && typeof node.props?.onPress === 'function',
  );
}

function buttonWithText(tree: Tree, text: string): Instance {
  const found = buttons(tree).find((node) => textOf(node).includes(text));
  if (!found) throw new Error(`No button with text ${text}`);
  return found;
}

function allText(tree: Tree): string {
  return tree.root.findAll(() => true).map(textOf).join(' ');
}

jest.setTimeout(60_000);

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await renderer.act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderScreen(): Promise<Tree> {
  let tree!: Tree;
  await renderer.act(async () => {
    tree = renderer.create(<CashOutScreen />);
  });
  await flush();
  await flush();
  return tree;
}

async function unmount(tree: Tree): Promise<void> {
  await renderer.act(async () => {
    tree.unmount();
  });
}

const liveOrder = (createdAt: string) => ({
  id: 'ofr_test_order',
  status: 'initiated',
  amountStableCoin: 5,
  amountNGN: 7500,
  depositAddress: 'GDEPOSITADDRESS',
  rate: 1500,
  createdAt,
});

beforeEach(() => {
  jest.clearAllMocks();
});

describe('cash-out screen resume and expiry', () => {
  it('restores a saved deposit hash and keeps Pay disabled as sent', async () => {
    mockActiveOrder.mockResolvedValue({
      id: 'ofr_test_order',
      token: 'token_test',
      payHash: 'tx_deposit_hash',
    });
    mockGetOrderStatus.mockResolvedValue(liveOrder(new Date().toISOString()));

    const tree = await renderScreen();

    const pay = buttonWithText(tree, 'Sent — processing your payout');
    expect(pay.props.disabled).toBe(true);
    expect(allText(tree)).not.toContain('Pay 5 USDC from this wallet');

    await unmount(tree);
  });

  it('disables Pay at 0:00 for an unpaid resumed order and offers a new one', async () => {
    const tenMinutesAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    mockActiveOrder.mockResolvedValue({ id: 'ofr_test_order', token: 'token_test' });
    mockGetOrderStatus.mockResolvedValue(liveOrder(tenMinutesAgo));

    const tree = await renderScreen();

    const pay = buttonWithText(tree, 'Order expired');
    expect(pay.props.disabled).toBe(true);
    expect(allText(tree)).toContain('This order has expired');
    expect(buttonWithText(tree, 'Start a new cash-out').props.disabled).toBeFalsy();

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

    const pay = buttonWithText(tree, 'Sent — processing your payout');
    expect(pay.props.disabled).toBe(true);
    expect(allText(tree)).not.toContain('This order has expired');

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
        await renderer.act(async () => {
          jest.advanceTimersByTime(6000);
        });
        await flush();
      }

      expect(allText(tree)).toContain('We cannot refresh this order');
      const pay = buttonWithText(tree, 'Pay 5 USDC from this wallet');
      expect(pay.props.disabled).toBe(false);
      expect(allText(tree)).not.toContain('NOT COMPLETED');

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
    await renderer.act(async () => {
      (amount.props.onChangeText as (text: string) => void)('1000');
    });
    await renderer.act(async () => {
      (buttonWithText(tree, 'Continue').props.onPress as () => void)();
    });

    const tapSaved = async () => {
      const saved = tree.root.findAll((node) => typeof node.props?.onPick === 'function')[0];
      await renderer.act(async () => {
        (saved.props.onPick as (key: string) => void)('001:0000000001');
      });
      await flush();
    };

    await tapSaved();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(buttonWithText(tree, 'Continue').props.disabled).toBe(false);

    await tapSaved();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(buttonWithText(tree, 'Continue').props.disabled).toBe(false);

    await unmount(tree);
  });
});
