/** The provider holds an order open for ten minutes while waiting for USDC. */
export const CASH_OUT_ORDER_TTL_SECONDS = 600;

/**
 * How many status-poll failures in a row before the screen says the status
 * cannot be refreshed. The order is not failed: it may still be progressing.
 */
export const CASH_OUT_POLL_ERROR_NOTICE_AFTER = 3;

/**
 * Seconds left in an order, or null when its start time is unknown (a resumed
 * order before the first status read has supplied it).
 */
export function orderSecondsLeft(createdAt: number | null, now = Date.now()): number | null {
  if (createdAt === null) return null;
  return Math.max(0, CASH_OUT_ORDER_TTL_SECONDS - Math.floor((now - createdAt) / 1000));
}

/**
 * An order with no deposit paid is expired the moment its countdown hits zero.
 * A paid order must never be shown as expired, even if the countdown passes
 * zero while the payout is still being processed.
 */
export function isOrderExpired(secondsLeft: number | null, payHash: string | null): boolean {
  return payHash === null && secondsLeft === 0;
}

export type PayDisabledReason = 'busy' | 'paid' | 'expired' | 'checking' | null;

/**
 * Why the Pay button must stay disabled, or null when it may be tapped.
 *
 * `checking` covers a resumed order whose start time is not known yet: the
 * status read must succeed before the screen offers Pay again. A paid order
 * always stays disabled, and an unpaid order at 0:00 is disabled at once
 * without waiting for a status poll.
 */
export function payDisabledReason(input: {
  busy: boolean;
  payHash: string | null;
  secondsLeft: number | null;
  statusReadSucceeded: boolean;
}): PayDisabledReason {
  if (input.busy) return 'busy';
  if (input.payHash !== null) return 'paid';
  if (isOrderExpired(input.secondsLeft, input.payHash)) return 'expired';
  if (!input.statusReadSucceeded) return 'checking';
  return null;
}
