/**
 * A live onramp order has to survive the app being gone.
 *
 * Paying one means leaving for a banking app, and Android is free to kill this
 * process while that happens. The order was held in component state alone, so
 * coming back landed on the amount field with the account number gone — having
 * been told to transfer money to an account the user can no longer see, and
 * with no way to find out whether it arrived. The obvious recovery is to create
 * another order, which leaves two live accounts against one payment.
 */

import { forgetOnrampOrder, loadOnrampOrder, rememberOnrampOrder } from '../onramp';
import type { OnrampOrder } from '../onramp';
import { LATE_CHECK_GRACE_MS, UNPAID_KEPT_MS } from '../onrampOrderState';

jest.mock('../walletStore', () => ({ getWalletAddress: jest.fn(async () => null) }));

const ORDER: OnrampOrder = {
  orderId: 'ofr_123',
  customerRef: 'veil_abc',
  accountNumber: '0123456789',
  bankName: 'Test Bank',
  accountName: 'Veil Onramp',
  amountNgn: 1000,
  amountStableCoin: 0.69,
  fee: 0,
  expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
  status: 'pending',
};

beforeEach(async () => {
  await forgetOnrampOrder();
});

describe('loadOnrampOrder', () => {
  it('restores the account number and the clock', async () => {
    await rememberOnrampOrder(ORDER);

    // The whole order, not just the id: `expiresAt` is absent from the status
    // response, and a restored screen with no countdown cannot say the one
    // thing that matters — whether this account still accepts the payment.
    await expect(loadOnrampOrder()).resolves.toMatchObject({
      orderId: 'ofr_123',
      accountNumber: '0123456789',
      expiresAt: ORDER.expiresAt,
    });
  });

  // For a day it is kept, and shown as over (never as one to pay): somebody who sent the
  // transfer from their bank app and did not say so comes back to it.
  it('keeps an unpaid order for a day after its time, then clears it', async () => {
    await rememberOnrampOrder({ ...ORDER, expiresAt: new Date(Date.now() - 1000).toISOString() });
    await expect(loadOnrampOrder()).resolves.toMatchObject({ orderId: 'ofr_123' });
    await rememberOnrampOrder({ ...ORDER, expiresAt: new Date(Date.now() - UNPAID_KEPT_MS).toISOString() });

    await expect(loadOnrampOrder()).resolves.toBeNull();
    // Cleared on the way out, so the next launch does not re-read it.
    await expect(loadOnrampOrder()).resolves.toBeNull();
  });

  // When the user already tapped "I've sent the transfer", dropping the order
  // loses their order reference across a restart. Keep it during and after the
  // extra checking window until they complete or explicitly dismiss it.
  it('retains a paid-claimed order past expiresAt during the bounded grace window', async () => {
    const paidOrder: OnrampOrder = {
      ...ORDER,
      paidClaimed: true,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    };
    await rememberOnrampOrder(paidOrder);

    await expect(loadOnrampOrder()).resolves.toMatchObject({
      orderId: 'ofr_123',
      paidClaimed: true,
      expiresAt: paidOrder.expiresAt,
    });
  });

  it('retains a paid-claimed order after the extra window so the user does not lose their reference on reopen', async () => {
    const stalePaidOrder: OnrampOrder = {
      ...ORDER,
      paidClaimed: true,
      expiresAt: new Date(Date.now() - LATE_CHECK_GRACE_MS - 60_000).toISOString(),
    };
    await rememberOnrampOrder(stalePaidOrder);

    await expect(loadOnrampOrder()).resolves.toMatchObject({
      orderId: 'ofr_123',
      paidClaimed: true,
      expiresAt: stalePaidOrder.expiresAt,
    });
  });

  it('retains a paid-claimed order that ended in failed or unconfirmed across restarts', async () => {
    const failedPaidOrder: OnrampOrder = {
      ...ORDER,
      paidClaimed: true,
      terminalStep: 'failed',
      status: 'failed',
      expiresAt: new Date(Date.now() - LATE_CHECK_GRACE_MS - 60_000).toISOString(),
    };
    await rememberOnrampOrder(failedPaidOrder);

    await expect(loadOnrampOrder()).resolves.toMatchObject({
      orderId: 'ofr_123',
      paidClaimed: true,
      terminalStep: 'failed',
    });
  });

  it('has no order after one is forgotten', async () => {
    await rememberOnrampOrder(ORDER);
    await forgetOnrampOrder();

    await expect(loadOnrampOrder()).resolves.toBeNull();
  });

  it('has no order when nothing was stored', async () => {
    await expect(loadOnrampOrder()).resolves.toBeNull();
  });
});
