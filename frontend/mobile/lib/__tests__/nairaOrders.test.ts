/**
 * Naira order log tests (#1372).
 *
 * Acceptance criteria verified here:
 *  - A finished cash-out and a finished buy are still listed after a restart
 *  - Failed, expired and refunded orders are listed with an honest status
 *  - Pending orders are re-checked when the log is opened
 *  - No account number, account name, phone number or NIN is stored
 *  - The read token is gone once an order has ended
 *  - The log is capped at 50 entries
 *
 * Every fixture below is synthetic. No value belongs to a real person.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  NAIRA_ORDERS_KEY,
  MAX_NAIRA_ORDERS,
  clearNairaOrders,
  getNairaOrder,
  getNairaOrders,
  isNairaOrderTerminal,
  markNairaOrderEnded,
  recheckPendingNairaOrders,
  sanitizeNairaOrder,
  saveNairaOrder,
  updateNairaOrder,
} from '../nairaOrders';

const FAKE_BANK_NAME = 'Example Bank';
const FAKE_ACCOUNT_NUMBER = '0000000000';
const FAKE_ACCOUNT_NAME = 'TEST ACCOUNT HOLDER';
const FAKE_PHONE = '00000000000';
const FAKE_NIN = '00000000000';

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('naira order log', () => {
  it('persists a cash-out that survives a fresh read', async () => {
    await saveNairaOrder({
      kind: 'cashout',
      orderId: 'cashout_1',
      amountNGN: 7500,
      amountCrypto: 5.4,
      asset: 'usdc',
      status: 'disbursed',
      time: 1000,
      bankName: FAKE_BANK_NAME,
      txHash: 'deadbeef',
    });

    const orders = await getNairaOrders('cashout');
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      kind: 'cashout',
      orderId: 'cashout_1',
      amountNGN: 7500,
      amountCrypto: 5.4,
      asset: 'usdc',
      status: 'disbursed',
      time: 1000,
      bankName: FAKE_BANK_NAME,
      txHash: 'deadbeef',
    });
  });

  it('persists a buy that survives a fresh read', async () => {
    await saveNairaOrder({
      kind: 'buy',
      orderId: 'buy_1',
      amountNGN: 10000,
      amountCrypto: 42.5,
      asset: 'xlm',
      status: 'completed',
      time: 2000,
      customerRef: 'veil_test_ref',
    });

    const orders = await getNairaOrders('buy');
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      kind: 'buy',
      orderId: 'buy_1',
      amountNGN: 10000,
      amountCrypto: 42.5,
      asset: 'xlm',
      status: 'completed',
      customerRef: 'veil_test_ref',
    });
  });

  it('keeps failed, expired, refunded and cancelled orders with an honest status', async () => {
    await saveNairaOrder({ kind: 'cashout', orderId: 'c_fail', amountNGN: 1, status: 'failed', time: 1 });
    await saveNairaOrder({ kind: 'buy', orderId: 'b_exp', amountNGN: 2, status: 'expired', time: 2 });
    await saveNairaOrder({
      kind: 'cashout',
      orderId: 'c_refund',
      amountNGN: 3,
      status: 'refunded (failed)',
      time: 3,
    });
    await saveNairaOrder({ kind: 'cashout', orderId: 'c_cancel', amountNGN: 4, status: 'cancelled', time: 4 });

    const orders = await getNairaOrders();
    expect(orders.map((o) => [o.orderId, o.status])).toEqual([
      ['c_cancel', 'cancelled'],
      ['c_refund', 'refunded (failed)'],
      ['b_exp', 'expired'],
      ['c_fail', 'failed'],
    ]);
  });

  it('drops personal data and keeps only receipt fields', async () => {
    const saved = await saveNairaOrder({
      kind: 'cashout',
      orderId: 'c_private',
      amountNGN: 5000,
      amountCrypto: 3,
      asset: 'usdc',
      status: 'pending',
      time: 100,
      bankName: FAKE_BANK_NAME,
      // None of these may survive.
      accountNumber: FAKE_ACCOUNT_NUMBER,
      bankAccount: FAKE_ACCOUNT_NUMBER,
      accountName: FAKE_ACCOUNT_NAME,
      bankCode: '999',
      phoneNumber: FAKE_PHONE,
      phone: FAKE_PHONE,
      nin: FAKE_NIN,
      bvn: FAKE_NIN,
    });

    expect(saved).not.toBeNull();
    const raw = (await AsyncStorage.getItem(NAIRA_ORDERS_KEY)) ?? '';
    expect(raw).toContain('c_private');
    expect(raw).not.toContain(FAKE_ACCOUNT_NUMBER);
    expect(raw).not.toContain(FAKE_ACCOUNT_NAME);
    expect(raw).not.toContain(FAKE_PHONE);
    expect(raw).not.toContain(FAKE_NIN);
    expect(raw).not.toContain('accountNumber');
    expect(raw).not.toContain('accountName');

    const stored = await getNairaOrder('cashout', 'c_private');
    expect(stored).toEqual({
      kind: 'cashout',
      orderId: 'c_private',
      amountNGN: 5000,
      amountCrypto: 3,
      asset: 'usdc',
      status: 'pending',
      time: 100,
      bankName: FAKE_BANK_NAME,
    });
  });

  it('keeps the read token only while the order is unfinished, and strips it when the order ends', async () => {
    await saveNairaOrder({
      kind: 'cashout',
      orderId: 'c_token',
      amountNGN: 5000,
      status: 'initiated',
      time: 100,
      readToken: 'secret-read-token',
    });
    expect((await getNairaOrder('cashout', 'c_token'))?.readToken).toBe('secret-read-token');

    await updateNairaOrder('cashout', 'c_token', { status: 'bank_queue' });
    expect((await getNairaOrder('cashout', 'c_token'))?.readToken).toBe('secret-read-token');

    await markNairaOrderEnded('cashout', 'c_token', 'settled');
    const ended = await getNairaOrder('cashout', 'c_token');
    expect(ended?.status).toBe('settled');
    expect(ended?.readToken).toBeUndefined();

    const raw = (await AsyncStorage.getItem(NAIRA_ORDERS_KEY)) ?? '';
    expect(raw).not.toContain('secret-read-token');
  });

  it('refuses to persist a read token alongside a terminal status', () => {
    const clean = sanitizeNairaOrder({
      kind: 'cashout',
      orderId: 'x',
      amountNGN: 1,
      status: 'refunded',
      readToken: 'secret-read-token',
    });
    expect(clean.readToken).toBeUndefined();
  });

  it('prunes a stale read token from an ended order on read', async () => {
    await AsyncStorage.setItem(
      NAIRA_ORDERS_KEY,
      JSON.stringify([
        {
          kind: 'cashout',
          orderId: 'c_old',
          amountNGN: 1000,
          asset: 'usdc',
          status: 'failed',
          time: 10,
          readToken: 'stale-token',
        },
      ]),
    );

    const orders = await getNairaOrders();
    expect(orders[0].readToken).toBeUndefined();
    expect(await AsyncStorage.getItem(NAIRA_ORDERS_KEY)).not.toContain('stale-token');
  });

  it('upserts by kind and order id without resetting stored fields', async () => {
    await saveNairaOrder({
      kind: 'cashout',
      orderId: 'c_upsert',
      amountNGN: 3000,
      amountCrypto: 2,
      asset: 'usdc',
      status: 'initiated',
      time: 500,
      bankName: FAKE_BANK_NAME,
      readToken: 'tok',
    });

    await saveNairaOrder({ kind: 'cashout', orderId: 'c_upsert', amountNGN: 3000 });
    const stored = await getNairaOrder('cashout', 'c_upsert');
    expect(stored?.status).toBe('initiated');
    expect(stored?.time).toBe(500);
    expect(stored?.bankName).toBe(FAKE_BANK_NAME);
  });

  it('keeps at most 50 orders, newest first', async () => {
    for (let i = 0; i < MAX_NAIRA_ORDERS + 5; i += 1) {
      await saveNairaOrder({
        kind: 'cashout',
        orderId: `c_${i}`,
        amountNGN: i,
        status: 'completed',
        time: 1000 + i,
      });
    }
    const orders = await getNairaOrders();
    expect(orders).toHaveLength(MAX_NAIRA_ORDERS);
    // The oldest five were dropped; the newest is first.
    expect(orders[0].orderId).toBe(`c_${MAX_NAIRA_ORDERS + 4}`);
    expect(orders.find((o) => o.orderId === 'c_0')).toBeUndefined();
  });

  it('does not break the flow when storage throws', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await expect(
      saveNairaOrder({ kind: 'buy', orderId: 'b_err', amountNGN: 100, status: 'pending' }),
    ).resolves.toBeNull();
    warn.mockRestore();
  });

  it('clears the log', async () => {
    await saveNairaOrder({ kind: 'buy', orderId: 'b_clear', amountNGN: 100 });
    await clearNairaOrders();
    expect(await getNairaOrders()).toEqual([]);
  });

  it('classifies terminal statuses with the shared vocabulary', () => {
    expect(isNairaOrderTerminal('initiated')).toBe(false);
    expect(isNairaOrderTerminal('settlement_pending')).toBe(false);
    expect(isNairaOrderTerminal('settled')).toBe(true);
    expect(isNairaOrderTerminal('disbursed')).toBe(true);
    expect(isNairaOrderTerminal('refunded (failed)')).toBe(true);
    expect(isNairaOrderTerminal('expired')).toBe(true);
    expect(isNairaOrderTerminal('cancelled')).toBe(true);
  });
});

describe('recheckPendingNairaOrders', () => {
  it('re-checks a pending cash-out and a pending buy, and retires the cash-out token on ending', async () => {
    await saveNairaOrder({
      kind: 'cashout',
      orderId: 'c_pending',
      amountNGN: 5000,
      amountCrypto: 3,
      asset: 'usdc',
      status: 'initiated',
      time: 1,
      readToken: 'live-token',
    });
    await saveNairaOrder({
      kind: 'buy',
      orderId: 'b_pending',
      amountNGN: 2000,
      amountCrypto: 10,
      asset: 'xlm',
      status: 'pending',
      time: 2,
      customerRef: 'veil_ref',
    });
    await saveNairaOrder({
      kind: 'cashout',
      orderId: 'c_done',
      amountNGN: 1,
      status: 'settled',
      time: 3,
    });

    const getOfframpStatusFn = jest.fn(async () => ({
      id: 'c_pending',
      status: 'disbursed',
      amountStableCoin: 3.1,
      amountNGN: 5100,
    }));
    const getOnrampStatusFn = jest.fn(async () => ({
      orderId: 'b_pending',
      customerRef: 'veil_ref',
      status: 'expired',
      amount: 10,
      amountNgn: 2000,
      bankName: FAKE_BANK_NAME,
      accountNumber: '0000000000',
      accountName: FAKE_ACCOUNT_NAME,
    }));

    const orders = await recheckPendingNairaOrders({
      getOfframpStatusFn: getOfframpStatusFn as never,
      getOnrampStatusFn: getOnrampStatusFn as never,
    });

    expect(getOfframpStatusFn).toHaveBeenCalledWith('c_pending', 'live-token');
    expect(getOnrampStatusFn).toHaveBeenCalledWith('veil_ref', 'b_pending');

    const cashout = orders.find((o) => o.orderId === 'c_pending');
    expect(cashout?.status).toBe('disbursed');
    expect(cashout?.amountNGN).toBe(5100);
    expect(cashout?.amountCrypto).toBe(3.1);
    expect(cashout?.readToken).toBeUndefined();

    const buy = orders.find((o) => o.orderId === 'b_pending');
    expect(buy?.status).toBe('expired');

    // Finished orders are not re-queried.
    expect(getOfframpStatusFn).toHaveBeenCalledTimes(1);
    expect(getOnrampStatusFn).toHaveBeenCalledTimes(1);

    // Re-check response data about the bank account is never persisted.
    const raw = (await AsyncStorage.getItem(NAIRA_ORDERS_KEY)) ?? '';
    expect(raw).not.toContain(FAKE_ACCOUNT_NUMBER);
    expect(raw).not.toContain(FAKE_ACCOUNT_NAME);
  });

  it('leaves the stored status alone when the re-check fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await saveNairaOrder({
      kind: 'cashout',
      orderId: 'c_unreachable',
      amountNGN: 100,
      status: 'initiated',
      time: 1,
      readToken: 'tok',
    });

    const orders = await recheckPendingNairaOrders({
      getOfframpStatusFn: jest.fn(async () => {
        throw new Error('offline');
      }) as never,
      getOnrampStatusFn: jest.fn() as never,
    });

    expect(orders.find((o) => o.orderId === 'c_unreachable')?.status).toBe('initiated');
    warn.mockRestore();
  });
});
