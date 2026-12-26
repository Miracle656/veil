/**
 * Unit tests for `onrampOrderState.ts` — the pure state-transition logic for
 * buying crypto with naira.
 */

import {
  LATE_CHECK_GRACE_MS,
  UNPAID_KEPT_MS,
  classifyOnrampStatus,
  isOrderRetentionActive,
  lateCheckSecondsRemaining,
  resolveFinalStatusCheck,
  resolveRestoredOnrampStep,
  shouldPollOnramp,
  transitionOnStatus,
  transitionOnTick,
  type OnrampStep,
} from '../onrampOrderState';

const BASE_TIME = Date.parse('2026-11-23T12:00:00.000Z');
const EXPIRES_AT = new Date(BASE_TIME + 10 * 60_000).toISOString();
const EXPIRES_MS = Date.parse(EXPIRES_AT);

describe('shouldPollOnramp', () => {
  it.each<OnrampStep>(['pay', 'waiting', 'waiting_late'])(
    'returns true while actively awaiting payment (%s)',
    (step) => {
      expect(shouldPollOnramp(step)).toBe(true);
    },
  );

  it.each<OnrampStep>(['amount', 'confirm', 'done', 'expired', 'failed', 'unconfirmed'])(
    'returns false for pre-order and terminal steps (%s)',
    (step) => {
      expect(shouldPollOnramp(step)).toBe(false);
    },
  );
});

describe('classifyOnrampStatus', () => {
  it.each(['complete', 'completed', 'SUCCESS', 'settled', 'delivered', 'disbursed', 'payment_completed'])(
    'classifies %s as done',
    (status) => {
      expect(classifyOnrampStatus(status)).toBe('done');
    },
  );

  it.each(['failed', 'cancelled', 'canceled', 'refunded', 'reversed', 'expired', 'timeout', 'refund completed', 'failed: account not found'])(
    'classifies %s as failed',
    (status) => {
      expect(classifyOnrampStatus(status)).toBe('failed');
    },
  );

  it.each([
    'initiated',
    'pending',
    'processing',
    'awaiting_payment',
    'in_progress',
    'success_pending',
    'cancel_requested',
    'settlement_pending',
    'refund_pending',
    'incomplete',
    'unsuccessful',
    'not_completed',
    '',
  ])('keeps %s as pending (neither done nor failed)', (status) => {
    expect(classifyOnrampStatus(status)).toBe('pending');
  });
});

describe('transitionOnTick', () => {
  it('keeps an unpaid order in pay before expiresAt', () => {
    expect(transitionOnTick('pay', EXPIRES_AT, EXPIRES_MS - 1_000)).toEqual({
      step: 'pay',
      forgetOrder: false,
    });
  });

  it('moves an unpaid order from pay to expired at expiresAt and keeps it: the transfer may be on its way', () => {
    expect(transitionOnTick('pay', EXPIRES_AT, EXPIRES_MS)).toEqual({
      step: 'expired',
      forgetOrder: false,
    });
  });

  it('keeps waiting in waiting before expiresAt', () => {
    expect(transitionOnTick('waiting', EXPIRES_AT, EXPIRES_MS - 1_000)).toEqual({
      step: 'waiting',
      forgetOrder: false,
    });
  });

  it('moves waiting to waiting_late (never expired) when the window closes, keeping the saved order', () => {
    expect(transitionOnTick('waiting', EXPIRES_AT, EXPIRES_MS)).toEqual({
      step: 'waiting_late',
      forgetOrder: false,
    });
    expect(
      transitionOnTick('waiting', EXPIRES_AT, EXPIRES_MS + LATE_CHECK_GRACE_MS - 1_000),
    ).toEqual({
      step: 'waiting_late',
      forgetOrder: false,
    });
  });

  it('keeps waiting_late active until the bounded grace period ends', () => {
    expect(
      transitionOnTick('waiting_late', EXPIRES_AT, EXPIRES_MS + LATE_CHECK_GRACE_MS - 1_000),
    ).toEqual({
      step: 'waiting_late',
      forgetOrder: false,
    });
  });

  it('moves waiting_late to unconfirmed (never failed or expired) while retaining the order reference once the grace period ends', () => {
    expect(
      transitionOnTick('waiting_late', EXPIRES_AT, EXPIRES_MS + LATE_CHECK_GRACE_MS),
    ).toEqual({
      step: 'unconfirmed',
      forgetOrder: false,
    });
  });

  it('moves waiting directly to unconfirmed while retaining the order if the clock jumped past the full grace period', () => {
    expect(
      transitionOnTick('waiting', EXPIRES_AT, EXPIRES_MS + LATE_CHECK_GRACE_MS + 60_000),
    ).toEqual({
      step: 'unconfirmed',
      forgetOrder: false,
    });
  });

  it.each<OnrampStep>(['amount', 'confirm', 'done', 'expired', 'failed', 'unconfirmed'])(
    'does not alter terminal or pre-order step %s on tick',
    (step) => {
      expect(
        transitionOnTick(step, EXPIRES_AT, EXPIRES_MS + LATE_CHECK_GRACE_MS + 60_000),
      ).toEqual({
        step,
        forgetOrder: false,
      });
    },
  );
});

describe('transitionOnStatus', () => {
  it('moves pay, waiting, and waiting_late to done when a transfer settles (including late arrivals)', () => {
    for (const step of ['pay', 'waiting', 'waiting_late'] as const) {
      expect(transitionOnStatus(step, 'completed')).toEqual({
        step: 'done',
        forgetOrder: true,
      });
      expect(transitionOnStatus(step, 'SUCCESS')).toEqual({
        step: 'done',
        forgetOrder: true,
      });
      expect(transitionOnStatus(step, 'settled')).toEqual({
        step: 'done',
        forgetOrder: true,
      });
    }
  });

  it('forgets an unpaid order on failure, cancellation, refund, reversal, or expiry', () => {
    for (const status of ['failed', 'cancelled', 'refunded', 'reversed', 'expired']) {
      expect(transitionOnStatus('pay', status)).toEqual({
        step: 'failed',
        forgetOrder: true,
      });
    }
  });

  it('moves waiting and waiting_late to failed while retaining the saved order reference', () => {
    for (const step of ['waiting', 'waiting_late'] as const) {
      for (const status of ['failed', 'cancelled', 'refunded', 'reversed', 'expired']) {
        expect(transitionOnStatus(step, status)).toEqual({
          step: 'failed',
          forgetOrder: false,
        });
      }
    }
  });

  it('stays in the current step for pending, processing, refund_pending, incomplete, unsuccessful, and success_pending', () => {
    for (const step of ['pay', 'waiting', 'waiting_late'] as const) {
      for (const status of [
        'initiated',
        'pending',
        'processing',
        'refund_pending',
        'success_pending',
        'incomplete',
        'unsuccessful',
      ]) {
        expect(transitionOnStatus(step, status)).toEqual({
          step,
          forgetOrder: false,
        });
      }
    }
  });

  it('ignores late status responses once in a terminal step', () => {
    expect(transitionOnStatus('done', 'failed')).toEqual({
      step: 'done',
      forgetOrder: false,
    });
    expect(transitionOnStatus('failed', 'completed')).toEqual({
      step: 'failed',
      forgetOrder: false,
    });
    expect(transitionOnStatus('unconfirmed', 'completed')).toEqual({
      step: 'unconfirmed',
      forgetOrder: false,
    });
  });
});

describe('resolveFinalStatusCheck', () => {
  it('moves to done and forgets the order if the transfer settled before the final check', () => {
    expect(resolveFinalStatusCheck('settled')).toEqual({
      step: 'done',
      forgetOrder: true,
    });
    expect(resolveFinalStatusCheck('completed')).toEqual({
      step: 'done',
      forgetOrder: true,
    });
  });

  it('moves to failed while retaining the order if the final check reports failure', () => {
    expect(resolveFinalStatusCheck('failed')).toEqual({
      step: 'failed',
      forgetOrder: false,
    });
    expect(resolveFinalStatusCheck('refunded')).toEqual({
      step: 'failed',
      forgetOrder: false,
    });
    expect(resolveFinalStatusCheck('reversed')).toEqual({
      step: 'failed',
      forgetOrder: false,
    });
    expect(resolveFinalStatusCheck('expired')).toEqual({
      step: 'failed',
      forgetOrder: false,
    });
  });

  it('moves to unconfirmed while retaining the order when still pending, ambiguous, or unreachable', () => {
    for (const status of ['pending', 'processing', 'refund_pending', 'incomplete', 'unsuccessful', null]) {
      expect(resolveFinalStatusCheck(status)).toEqual({
        step: 'unconfirmed',
        forgetOrder: false,
      });
    }
  });
});

describe('isOrderRetentionActive and resolveRestoredOnrampStep', () => {
  it('retains an unpaid order and restores it to pay, and for a day after its time as one that is over', () => {
    expect(isOrderRetentionActive(EXPIRES_AT, false, EXPIRES_MS - 1_000)).toBe(true);
    expect(resolveRestoredOnrampStep(EXPIRES_AT, false, EXPIRES_MS - 1_000)).toBe('pay');

    for (const after of [0, UNPAID_KEPT_MS - 1_000]) {
      expect(isOrderRetentionActive(EXPIRES_AT, false, EXPIRES_MS + after)).toBe(true);
      expect(resolveRestoredOnrampStep(EXPIRES_AT, false, EXPIRES_MS + after)).toBe('expired');
    }
    expect(isOrderRetentionActive(EXPIRES_AT, false, EXPIRES_MS + UNPAID_KEPT_MS)).toBe(false);
    expect(resolveRestoredOnrampStep(EXPIRES_AT, false, EXPIRES_MS + UNPAID_KEPT_MS)).toBeNull();
  });

  it('retains a paid-claimed order before, during, and after the bounded grace period so the reference is never lost', () => {
    // Still inside the original payment window
    expect(isOrderRetentionActive(EXPIRES_AT, true, EXPIRES_MS - 1_000)).toBe(true);
    expect(resolveRestoredOnrampStep(EXPIRES_AT, true, EXPIRES_MS - 1_000)).toBe('waiting');

    // Past the payment window, inside the extra checking period
    expect(isOrderRetentionActive(EXPIRES_AT, true, EXPIRES_MS + 60_000)).toBe(true);
    expect(resolveRestoredOnrampStep(EXPIRES_AT, true, EXPIRES_MS + 60_000)).toBe('waiting_late');

    // Past the bounded extra checking period: still retained, restores to unconfirmed
    expect(isOrderRetentionActive(EXPIRES_AT, true, EXPIRES_MS + LATE_CHECK_GRACE_MS)).toBe(true);
    expect(
      resolveRestoredOnrampStep(EXPIRES_AT, true, EXPIRES_MS + LATE_CHECK_GRACE_MS),
    ).toBe('unconfirmed');
  });

  it('retains and restores persisted terminal failed or unconfirmed states for paid-claimed orders', () => {
    expect(
      isOrderRetentionActive(EXPIRES_AT, true, EXPIRES_MS + LATE_CHECK_GRACE_MS + 60_000, 'failed'),
    ).toBe(true);
    expect(
      resolveRestoredOnrampStep(
        EXPIRES_AT,
        true,
        EXPIRES_MS + LATE_CHECK_GRACE_MS + 60_000,
        'failed',
      ),
    ).toBe('failed');

    expect(
      isOrderRetentionActive(
        EXPIRES_AT,
        true,
        EXPIRES_MS + LATE_CHECK_GRACE_MS + 60_000,
        'unconfirmed',
      ),
    ).toBe(true);
    expect(
      resolveRestoredOnrampStep(
        EXPIRES_AT,
        true,
        EXPIRES_MS + LATE_CHECK_GRACE_MS + 60_000,
        'unconfirmed',
      ),
    ).toBe('unconfirmed');
  });

  it('rejects an unreadable expiresAt timestamp when no terminalStep is stored', () => {
    expect(isOrderRetentionActive('not-a-date', true, BASE_TIME)).toBe(false);
    expect(resolveRestoredOnrampStep('not-a-date', true, BASE_TIME)).toBeNull();
  });
});

describe('lateCheckSecondsRemaining', () => {
  it('counts down the bounded extra checking window and clamps at 0', () => {
    expect(lateCheckSecondsRemaining(EXPIRES_AT, EXPIRES_MS)).toBe(LATE_CHECK_GRACE_MS / 1000);
    expect(lateCheckSecondsRemaining(EXPIRES_AT, EXPIRES_MS + 90_000)).toBe(
      LATE_CHECK_GRACE_MS / 1000 - 90,
    );
    expect(lateCheckSecondsRemaining(EXPIRES_AT, EXPIRES_MS + LATE_CHECK_GRACE_MS + 5_000)).toBe(
      0,
    );
    expect(lateCheckSecondsRemaining('invalid', BASE_TIME)).toBe(0);
  });
});
