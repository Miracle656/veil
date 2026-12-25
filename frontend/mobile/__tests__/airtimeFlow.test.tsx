/**
 * Flow-level tests for the airtime screen (#1141).
 *
 * The unit-level pieces — status classification, the poller, fee preview — each
 * have tests. What is exercised here is the path the person actually walks:
 * enter, preview the charge, confirm, spend, poll, land somewhere terminal.
 *
 * Every provider and spend call is mocked. Linq has no sandbox and every real
 * call moves money, so nothing below can reach it: `payBill`, `getBillStatus`,
 * `spendAsset` and `previewSpendFee` are all replaced at the module boundary.
 *
 * The assertions are on what the person is told, because that is what decides
 * whether they pay twice. A spend that succeeds while the poll times out must
 * not be described as a failure; a spend that never happened must not leave an
 * order polling forever.
 *
 * Addresses are full 56-character `G…` fixtures rather than placeholders: a
 * shortened address in a fixture is how contributors end up inventing one.
 */

import { act, byId, draw, press, wordsOf, type Tree } from '../components/kit/testing';

import { USDC_MAINNET_ISSUER } from '../lib/assets';
import { NotEnoughToSend } from '../lib/spendAsset';

/** Fee-payer account: the classic wallet bills are refunded to. */
const REFUND_ADDRESS = 'GAGRKGE7T3J4BNTO5G7F2KOEJIKNYY4SK2QHZUD6HAF7C4DQHAUM7U27';

/** The deposit wallet `payBill` returns, which is where the crypto is sent. */
const LINQ_DEPOSIT_WALLET = 'GCCY3DVGYKNGBYNXVPVIQ6OGDXJN6VWNAKBDX4SLQIRHBEC3O2SU6R2Q';

/** Where a platform fee would be collected. */
const FEE_DESTINATION = 'GCDPRN5URKLVHTRRJZGFYHLMXXCZZWWVPT5QRHMCPKHNHB6SPFUZWFJ2';

const CUSTOMER_REF = 'veil_airtime_customer_123';
const PHONE = '08030000000';
const RATE = 1450;
/** ₦500 at ₦1,450 per USDC, at the 7 decimals both `payBill` and `spendAsset` use. */
const LOCKED_COST = 0.3448276;

// Mocks

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: mockPush, back: mockBack, canGoBack: () => true, replace: jest.fn() }),
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-keyboard-controller', () => ({ useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }) }));
jest.mock('../hooks/useReduceMotion', () => ({ useReduceMotion: () => true }));

jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn(async () => true),
}));

jest.mock('../hooks/useTheme', () => ({ useTheme: () => ({ isDark: true, colors: {} }) }));

const mockNetworkName = { current: 'mainnet' };
jest.mock('../hooks/useNetwork', () => ({
  useNetwork: () => ({ networkName: mockNetworkName.current }),
}));

jest.mock('../hooks/useSavedRecipients', () => ({
  useSavedRecipients: () => ({ recipients: [], save: jest.fn(), remove: jest.fn() }),
}));

// Whether Veil's fee is waived depends on the date, so it is set here: the file
// gives the same answer whatever day it runs on. Most of it walks an ordinary
// month; the last test walks the free one.
const mockFeeFree = { current: false };
jest.mock('../lib/airtimeFee', () => ({
  ...jest.requireActual('../lib/airtimeFee'),
  isAirtimeFeeFree: () => mockFeeFree.current,
}));

const mockDeploy = jest.fn();
jest.mock('../components/WalletProvider', () => ({
  useWallet: () => ({
    wallet: { address: 'C_SMART_WALLET', deploy: mockDeploy },
  }),
}));

const mockSpendAsset = jest.fn();
const mockPreviewSpendFee = jest.fn();
const mockSettleOrder = jest.fn();
const mockNoted = jest.fn();
jest.mock('../services/orderPay', () => {
  const actual = jest.requireActual('../lib/spendAsset');
  return {
    ...actual,
    // What it adds to the payment is checked in services/__tests__/orderPay.test.ts.
    payOrder: async ({ kind: _kind, orderId: _order, network: _network, ...payment }: Record<string, unknown>) => {
      const paid = await mockSpendAsset(payment);
      return typeof paid === 'string' ? { is: 'went-through', hash: paid } : paid;
    },
    settleOrder: (...args: unknown[]) => mockSettleOrder(...args),
    orderNoted: async (...args: unknown[]) => mockNoted(...args),
    previewSpendFee: (...args: unknown[]) => mockPreviewSpendFee(...args),
  };
});

const mockPayBill = jest.fn();
const mockGetBillStatus = jest.fn();
const mockGetOnrampRate = jest.fn();
const mockIsNairaVerified = jest.fn();
const mockGetCustomerRef = jest.fn();
jest.mock('../lib/onramp', () => {
  const actual = jest.requireActual('../lib/onramp');
  return {
    ...actual,
    payBill: (...args: unknown[]) => mockPayBill(...args),
    getBillStatus: (...args: unknown[]) => mockGetBillStatus(...args),
    getOnrampRate: (...args: unknown[]) => mockGetOnrampRate(...args),
    isNairaVerified: (...args: unknown[]) => mockIsNairaVerified(...args),
    getCustomerRef: (...args: unknown[]) => mockGetCustomerRef(...args),
  };
});

const mockGetFeePayerAddress = jest.fn();
jest.mock('../lib/activity', () => ({
  getFeePayerAddress: () => mockGetFeePayerAddress(),
}));

const mockSaveBillOrder = jest.fn();
const mockGetBillOrders = jest.fn();
jest.mock('../lib/billOrders', () => {
  const actual = jest.requireActual('../lib/billOrders');
  return {
    ...actual,
    saveBillOrder: (...args: unknown[]) => mockSaveBillOrder(...args),
    getBillOrders: (...args: unknown[]) => mockGetBillOrders(...args),
  };
});

// Imported after the mocks so the screen resolves the mocked modules.
// eslint-disable-next-line import/first
import AirtimeScreen from '../app/airtime';

const getAllText = (tree: Tree): string => wordsOf(tree).join(' ').replace(/\s+/g, ' ').trim();

async function flush() {
  await act(async () => {});
}

async function renderScreen(): Promise<Tree> {
  const tree = draw(<AirtimeScreen />);
  await flush();
  return tree;
}

const type = (tree: Tree, id: string, words: string) =>
  act(() => tree.root.findAll((n) => n.props.testID === id && typeof n.props.onChangeText === 'function').pop()!.props.onChangeText(words));

/** Fill the form and move to the check, where the fee is shown. */
async function enterForm(tree: Tree, coin: 'usdc' | 'xlm' = 'usdc') {
  if (coin !== 'usdc') {
    press(tree, 'airtime-coin-XLM');
    await flush();
  }
  type(tree, 'airtime-phone-input', PHONE);
  type(tree, 'airtime-amount-input', '500');
  await flush();
  press(tree, 'airtime-continue-btn');
  await flush();
  await flush();
}

async function pay(tree: Tree) {
  press(tree, 'airtime-pay');
  await flush();
  await flush();
}
const canPay = (tree: Tree) => byId(tree, 'airtime-pay')?.props.accessibilityState?.disabled === false;

function orderResponse() {
  return {
    id: 'ord_airtime_500_abc123',
    customerRef: CUSTOMER_REF,
    wallet: LINQ_DEPOSIT_WALLET,
    status: 'initiated',
  };
}

function statusResponse(status: string) {
  return {
    orderId: 'ord_airtime_500_abc123',
    customerRef: CUSTOMER_REF,
    status,
    billCategory: 'airtime',
    amountNgn: 500,
    amountStableCoin: LOCKED_COST,
    wallet: LINQ_DEPOSIT_WALLET,
    description: 'Airtime purchase',
  };
}

describe('Airtime flow (#1141)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    mockNetworkName.current = 'mainnet';
    mockFeeFree.current = false;
    mockGetCustomerRef.mockResolvedValue(CUSTOMER_REF);
    mockGetFeePayerAddress.mockResolvedValue(REFUND_ADDRESS);
    mockGetOnrampRate.mockResolvedValue(RATE);
    mockIsNairaVerified.mockResolvedValue(true);
    mockGetBillOrders.mockResolvedValue([]);
    // The screen persists the reservation with `.catch(...)` before spending.
    mockSaveBillOrder.mockImplementation(async () => undefined);
    mockPreviewSpendFee.mockResolvedValue(null);
    mockSettleOrder.mockReset().mockResolvedValue({ is: 'nothing' });
    mockPayBill.mockResolvedValue(orderResponse());
    mockSpendAsset.mockResolvedValue('airtime_spend_hash_abc123');
    mockGetBillStatus.mockResolvedValue(statusResponse('pending'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('takes the happy path from form to a delivered top-up', async () => {
    mockGetBillStatus.mockResolvedValue(statusResponse('settled'));

    const root = await renderScreen();
    await enterForm(root);

    // The confirm step shows what will be spent before the passkey prompt.
    const confirmText = getAllText(root);
    expect(confirmText).toContain(`₦500 airtime to ${PHONE} costs`);
    expect(confirmText).toContain('0.34 USDC');
    expect(confirmText).toContain('Network fee');
    // It leaves the person's own accounts, so Veil does not say that it pays.
    expect(confirmText).toContain('A little XLM');

    await pay(root);

    // A vend that settles must be reported as sent, with the number it went to.
    const doneText = getAllText(root);
    expect(doneText).toContain('Airtime sent');
    expect(doneText).toContain(`₦500 is on ${PHONE}`);
    expect(doneText).toContain('You spent');
    expect(doneText).toContain('0.34 USDC');

    // The spend went to the reserved order's wallet, for the locked amount.
    expect(mockPayBill).toHaveBeenCalledWith({
      customerRef: CUSTOMER_REF,
      billCategory: 'airtime',
      provider: 'MTN',
      customerId: PHONE,
      amountNgn: 500,
      amountStableCoin: LOCKED_COST,
      rate: RATE,
      coin: 'usdc',
      refundAddress: REFUND_ADDRESS,
    });
    // The issuer is what makes this USDC. `spendAsset` treats a missing asset
    // as native XLM, so asserting only `to` and `amount` would stay green on a
    // USDC-priced top-up that went out as XLM — which has happened.
    expect(mockSpendAsset).toHaveBeenCalledWith({
      to: LINQ_DEPOSIT_WALLET,
      amount: String(LOCKED_COST),
      asset: { code: 'USDC', issuer: USDC_MAINNET_ISSUER },
      deploy: mockDeploy,
      noVeilFee: false,
    });
  });

  it('pays an XLM top-up in XLM, with no asset on the spend', async () => {
    mockGetBillStatus.mockResolvedValue(statusResponse('settled'));

    const root = await renderScreen();
    await enterForm(root, 'xlm');
    await pay(root);

    expect(mockPayBill).toHaveBeenCalledWith(
      expect.objectContaining({ coin: 'xlm', amountStableCoin: LOCKED_COST }),
    );
    // No `asset` key at all: a missing asset is native XLM, which is what this
    // path means to send. An issuer here would silently pay in USDC instead.
    expect(mockSpendAsset).toHaveBeenCalledWith({
      to: LINQ_DEPOSIT_WALLET,
      amount: String(LOCKED_COST),
      deploy: mockDeploy,
      noVeilFee: false,
    });
  });

  it('shows the Veil fee before the passkey and stops when the wallet cannot cover the spend', async () => {
    mockPreviewSpendFee.mockResolvedValue({
      amount: '0.05',
      assetCode: 'USDC',
      assetIssuer: null,
      destination: FEE_DESTINATION,
    });
    mockSpendAsset.mockRejectedValue(new NotEnoughToSend(0.2, LOCKED_COST, 'USDC'));

    const root = await renderScreen();
    await enterForm(root);

    // Disclosed on the confirm step, not discovered in the history afterwards.
    const confirmText = getAllText(root);
    expect(confirmText).toContain('Veil fee');
    expect(confirmText).toContain('0.05 USDC');
    expect(canPay(root)).toBe(true);

    await pay(root);

    // The person is told what the wallet holds and that it is short — not sent
    // to a terminal failure, and not told they were charged.
    const text = getAllText(root);
    expect(text).toContain('This wallet holds 0.2 USDC, less than this top-up needs.');
    expect(text).not.toContain('Airtime sent');
    expect(text).not.toContain('No airtime came');
    // Still on the confirm step, with the order intact and nothing polled.
    expect(canPay(root)).toBe(true);
    expect(mockGetBillStatus).not.toHaveBeenCalled();
  });

  it('a payment that nobody confirmed is not offered again, and goes on when it went through', async () => {
    const root = await renderScreen();
    await enterForm(root);
    mockSpendAsset.mockResolvedValue({ is: 'not-yet', hash: 'lost' });
    // Nothing before it; from then on nobody knows.
    mockSettleOrder.mockResolvedValueOnce({ is: 'nothing' }).mockResolvedValue({ is: 'not-yet', orderId: 'x', hash: 'lost' });
    await pay(root);
    expect(getAllText(root)).toContain('Do not pay again');
    expect(canPay(root)).toBe(false);
    expect(mockPayBill).toHaveBeenCalledTimes(1);

    mockGetBillStatus.mockResolvedValue(statusResponse('settled'));
    mockSettleOrder.mockResolvedValue({ is: 'went-through', orderId: 'x', hash: 'lost' });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5_000);
    });
    expect(getAllText(root)).toContain('Airtime sent');
    expect(mockNoted).toHaveBeenCalledWith('airtime', 'lost');
    expect(mockPayBill).toHaveBeenCalledTimes(1);
  });

  it('until 31 December says so in one line, and asks for no fee in the preview and in the payment alike', async () => {
    mockFeeFree.current = true;

    const root = await renderScreen();
    expect(getAllText(root)).toContain('No Veil fee on airtime until 31 December.');
    // The clock passes midnight while the screen is open: what was shown holds.
    mockFeeFree.current = false;
    await enterForm(root);
    expect(getAllText(root)).toContain('Veil fee None until 31 December');
    await pay(root);

    expect(mockPreviewSpendFee).toHaveBeenCalled();
    for (const [params] of mockPreviewSpendFee.mock.calls) expect(params.noVeilFee).toBe(true);
    expect(mockSpendAsset).toHaveBeenCalledTimes(1);
    expect(mockSpendAsset.mock.calls[0][0].noVeilFee).toBe(true);
  });

  it('says nothing about a free fee on an ordinary day', async () => {
    const root = await renderScreen();
    expect(byId(root, 'airtime-fee-free')).toBeUndefined();
    await enterForm(root);
    await pay(root);
    expect(mockPreviewSpendFee.mock.calls[0][0].noVeilFee).toBe(false);
    expect(mockSpendAsset.mock.calls[0][0].noVeilFee).toBe(false);
  });

  it('stays on the confirm step and names the reason when the spend fails', async () => {
    mockSpendAsset.mockRejectedValue(
      new Error('The spending account could not cover the network fee.'),
    );

    const root = await renderScreen();
    await enterForm(root);
    await pay(root);

    const text = getAllText(root);
    expect(text).toContain('The spending account could not cover the network fee.');
    // No crypto left the wallet, so this is not a failed payment and must not
    // claim to be one.
    expect(text).not.toContain('No airtime came');
    expect(text).not.toContain('Airtime sent');
    expect(canPay(root)).toBe(true);
    expect(mockGetBillStatus).not.toHaveBeenCalled();
  });

  it('reports a poll timeout as unconfirmed, never as a failure', async () => {
    mockGetBillStatus.mockResolvedValue(statusResponse('pending'));

    const root = await renderScreen();
    await enterForm(root);
    await pay(root);

    // The bounded wait is 12 polls at 10 seconds apart.
    for (let i = 0; i < 12; i++) {
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
    }

    const text = getAllText(root);
    expect(text).toContain('Not known yet');
    expect(text).toContain('MTN is taking longer than usual to confirm it.');
    expect(text).toContain('Your top-up may already have arrived.');
    // The person has already been charged; saying it failed invites a second payment.
    expect(text).not.toContain('No airtime came');
    expect(text).toContain('Left this wallet');
    expect(text).toContain('Do not pay again yet.');
  });

  it('reports repeated poll errors as unconfirmed after three attempts', async () => {
    mockGetBillStatus.mockRejectedValue(new Error('network unreachable'));

    const root = await renderScreen();
    await enterForm(root);
    await pay(root);

    // First check fails immediately, then two interval retries reach the budget.
    for (let i = 0; i < 2; i++) {
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });
    }

    const text = getAllText(root);
    expect(text).toContain('Not known yet');
    expect(text).toContain('Veil asked 3 times and got no answer.');
    expect(text).toContain('Your top-up may already have arrived.');
    expect(text).not.toContain('No airtime came');
  });

  it('has no form for test money, and leads to the network', async () => {
    mockNetworkName.current = 'testnet';
    const root = await renderScreen();
    expect(byId(root, 'airtime-real-money')).toBeTruthy();
    expect(byId(root, 'airtime-amount-input')).toBeUndefined();
    expect(mockGetOnrampRate).not.toHaveBeenCalled();
    press(root, 'to-network');
    expect(mockPush).toHaveBeenCalledWith('/settings');
  });

  it('shows no price when the rate could not be read, and asks again', async () => {
    mockGetOnrampRate.mockRejectedValue(new Error('no answer'));
    const root = await renderScreen();
    type(root, 'airtime-amount-input', '500');
    type(root, 'airtime-phone-input', PHONE);
    expect(byId(root, 'rate-failed')).toBeTruthy();
    expect(byId(root, 'airtime-costs')).toBeUndefined();
    press(root, 'airtime-continue-btn');
    await flush();
    expect(byId(root, 'airtime-confirm')).toBeUndefined();
    mockGetOnrampRate.mockResolvedValue(RATE);
    press(root, 'rate-again');
    await flush();
    expect(getAllText(root)).toContain('0.34 USDC');
  });
});
