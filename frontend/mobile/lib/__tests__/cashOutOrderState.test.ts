import {
  CASH_OUT_ORDER_TTL_SECONDS,
  isOrderExpired,
  orderSecondsLeft,
  payDisabledReason,
} from '../cashOutOrderState';

describe('cash-out order state', () => {
  it('counts down from ten minutes and stops at zero', () => {
    const created = 1_000_000;
    expect(orderSecondsLeft(created, created)).toBe(CASH_OUT_ORDER_TTL_SECONDS);
    expect(orderSecondsLeft(created, created + 90_000)).toBe(510);
    expect(orderSecondsLeft(created, created + 900_000)).toBe(0);
  });

  it('has no countdown when the start time is unknown', () => {
    expect(orderSecondsLeft(null)).toBeNull();
  });

  it('expires an unpaid order at 0:00, but never a paid one', () => {
    expect(isOrderExpired(0, null)).toBe(true);
    expect(isOrderExpired(1, null)).toBe(false);
    expect(isOrderExpired(0, 'tx_hash')).toBe(false);
  });

  it('keeps Pay disabled for an expired order without waiting for a poll', () => {
    expect(
      payDisabledReason({ busy: false, payHash: null, secondsLeft: 0, statusReadSucceeded: true }),
    ).toBe('expired');
  });

  it('keeps Pay disabled after payment and while a resumed order is being checked', () => {
    expect(
      payDisabledReason({ busy: false, payHash: 'tx_hash', secondsLeft: 300, statusReadSucceeded: true }),
    ).toBe('paid');
    expect(
      payDisabledReason({ busy: false, payHash: null, secondsLeft: null, statusReadSucceeded: false }),
    ).toBe('checking');
    expect(
      payDisabledReason({ busy: false, payHash: null, secondsLeft: 300, statusReadSucceeded: true }),
    ).toBeNull();
  });
});
