import { purchaseOutcome } from './orderStand';

/**
 * Pure state-transition logic for the NGN buy (onramp) flow.
 *
 * Extracted from `app/buy-ngn.tsx` so every path — especially the difference
 * between an unpaid window timing out and a user who already tapped
 * "I've sent the transfer" — is deterministic and unit-tested.
 *
 * Key invariants:
 * - A user who said they paid (`waiting`) is NEVER sent to `expired` and NEVER
 *   told "nothing was charged". When the deposit window closes, they move to
 *   `waiting_late` and polling continues for `LATE_CHECK_GRACE_MS`.
 * - If a late transfer arrives during `waiting_late`, the screen moves to `done`.
 * - If the bounded grace window ends without confirmation, the caller runs one
 *   final status check before moving to `unconfirmed` (never `failed` and never
 *   telling them to pay again), and the stored order is retained so the user
 *   keeps their order reference across restarts until they dismiss it.
 * - If the provider explicitly reports a failed/cancelled/refunded/reversed/
 *   expired order, the screen leaves `pay`/`waiting`/`waiting_late` for
 *   `failed`, hiding the full account details and stopping the poll. When the
 *   user already said they paid, the stored order is retained so they do not
 *   lose their reference.
 */

export type OnrampStep =
  | 'amount'
  | 'confirm'
  | 'pay'
  | 'waiting'
  | 'waiting_late'
  | 'unconfirmed'
  | 'done'
  | 'expired'
  | 'failed';

/** Terminal steps that keep a paid-claimed order persisted across restarts. */
export type OnrampTerminalStep = 'failed' | 'unconfirmed';

export type OnrampStatusOutcome = 'done' | 'failed' | 'pending';

/**
 * How long after `expiresAt` we keep polling when the user has already tapped
 * "I've sent the transfer".
 */
export const LATE_CHECK_GRACE_MS = 10 * 60_000;

/** For how long an order that nobody called paid is kept after its time, and shown as over. */
export const UNPAID_KEPT_MS = 24 * 60 * 60_000;

export interface OnrampTransition {
  step: OnrampStep;
  forgetOrder: boolean;
}

/** How an order stands, by the one reader of the server's words (lib/orderStand.ts). */
export const classifyOnrampStatus = (status: string): OnrampStatusOutcome => purchaseOutcome(status);

/** True while the screen should keep polling status and running the timer. */
export function shouldPollOnramp(step: OnrampStep): boolean {
  return step === 'pay' || step === 'waiting' || step === 'waiting_late';
}

/**
 * Whether a stored order should still be kept on launch.
 *
 * Unpaid orders are kept for a day after `expiresAt` and restored as over, never as one
 * to pay: the transfer may have been sent without a word here. Orders where the user already said
 * they sent the transfer are retained even after the extra checking window
 * ends (or after a provider failure) so the user never loses their order
 * reference when closing and reopening the app; they are only cleared on
 * completion or explicit user dismissal.
 */
export function isOrderRetentionActive(
  expiresAt: string,
  paidClaimed: boolean,
  nowMs: number = Date.now(),
  terminalStep?: OnrampTerminalStep,
): boolean {
  if (paidClaimed) {
    if (terminalStep === 'failed' || terminalStep === 'unconfirmed') {
      return true;
    }
    return Number.isFinite(new Date(expiresAt).getTime());
  }

  const expMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expMs)) return false;
  return nowMs < expMs + UNPAID_KEPT_MS;
}

/**
 * Which step to restore a persisted order into on launch, or `null` if an
 * unpaid order is long past its expiry and should be dropped.
 */
export function resolveRestoredOnrampStep(
  expiresAt: string,
  paidClaimed: boolean,
  nowMs: number = Date.now(),
  terminalStep?: OnrampTerminalStep,
): 'pay' | 'expired' | 'waiting' | 'waiting_late' | 'unconfirmed' | 'failed' | null {
  if (paidClaimed) {
    if (terminalStep === 'failed') return 'failed';
    if (terminalStep === 'unconfirmed') return 'unconfirmed';

    const expMs = new Date(expiresAt).getTime();
    if (!Number.isFinite(expMs)) return null;
    if (nowMs < expMs) return 'waiting';
    if (nowMs < expMs + LATE_CHECK_GRACE_MS) return 'waiting_late';
    return 'unconfirmed';
  }

  const expMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expMs)) return null;
  if (nowMs < expMs) return 'pay';
  return nowMs < expMs + UNPAID_KEPT_MS ? 'expired' : null;
}

/** Whole seconds remaining in the post-expiry late-checking window. */
export function lateCheckSecondsRemaining(
  expiresAt: string,
  nowMs: number = Date.now(),
): number {
  const expMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expMs)) return 0;
  const ms = expMs + LATE_CHECK_GRACE_MS - nowMs;
  return Math.max(0, Math.floor(ms / 1000));
}

/**
 * Advance the step on a clock tick.
 */
export function transitionOnTick(
  step: OnrampStep,
  expiresAt: string,
  nowMs: number = Date.now(),
): OnrampTransition {
  const expMs = new Date(expiresAt).getTime();
  const validExpMs = Number.isFinite(expMs) ? expMs : 0;

  if (step === 'pay') {
    if (nowMs >= validExpMs) {
      return { step: 'expired', forgetOrder: false };
    }
    return { step: 'pay', forgetOrder: false };
  }

  if (step === 'waiting') {
    if (nowMs >= validExpMs + LATE_CHECK_GRACE_MS) {
      return { step: 'unconfirmed', forgetOrder: false };
    }
    if (nowMs >= validExpMs) {
      return { step: 'waiting_late', forgetOrder: false };
    }
    return { step: 'waiting', forgetOrder: false };
  }

  if (step === 'waiting_late') {
    if (nowMs >= validExpMs + LATE_CHECK_GRACE_MS) {
      return { step: 'unconfirmed', forgetOrder: false };
    }
    return { step: 'waiting_late', forgetOrder: false };
  }

  return { step, forgetOrder: false };
}

/**
 * Advance the step when a status poll returns a provider status string.
 */
export function transitionOnStatus(
  step: OnrampStep,
  status: string,
): OnrampTransition {
  if (!shouldPollOnramp(step)) {
    return { step, forgetOrder: false };
  }

  const outcome = classifyOnrampStatus(status);
  if (outcome === 'done') {
    return { step: 'done', forgetOrder: true };
  }

  if (outcome === 'failed') {
    // Only drop the saved order automatically when the user has not claimed
    // they sent the transfer; paid-claimed users keep their reference.
    return { step: 'failed', forgetOrder: step === 'pay' };
  }

  return { step, forgetOrder: false };
}

/**
 * Resolve the final status check performed before giving up and showing
 * `unconfirmed` for a user who said they paid.
 */
export function resolveFinalStatusCheck(status: string | null): OnrampTransition {
  if (status !== null) {
    const outcome = classifyOnrampStatus(status);
    if (outcome === 'done') {
      return { step: 'done', forgetOrder: true };
    }
    if (outcome === 'failed') {
      return { step: 'failed', forgetOrder: false };
    }
  }
  return { step: 'unconfirmed', forgetOrder: false };
}
