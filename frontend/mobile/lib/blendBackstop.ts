import {
  BackstopPoolUser,
  BackstopPoolV2,
  PoolMetadata,
  type Network,
} from '@blend-capital/blend-sdk';

import { getNetwork } from './network';

/**
 * Blend backstop withdrawal queue presentation helpers and read-only contract
 * loaders for mobile.
 *
 * This module intentionally owns presentation and read-only state only — all
 * transaction building, confirmation, fee-payer checks, and signing belong to
 * the backstop mechanism (#1297 / #1355).
 *
 * Design rules enforced here:
 * - Never hardcode a queue-length table (V1 vs V2) or silently fall back across
 *   versions on a network error: queue duration is derived from the contract's
 *   returned expiration (`Q4W.exp`) when available, or stated without inventing
 *   a day count.
 * - Never invent a maturity date (such as `now`) for a matured entry whose
 *   `Q4W.exp` was not preserved.
 * - Never swallow RPC/contract read failures into `null` or `[]`: errors
 *   propagate so callers never show a failed read as "no position".
 * - State only values read from the contract (`PoolMetadata.status`,
 *   `PoolMetadata.backstopRate`, `backstopPool.emissions`), never unverified
 *   claims about protocol behaviour.
 * - This is NOT a user-chosen savings timelock (unlike #1278): it is a queue
 *   enforced by the Blend backstop contract.
 */

export interface BackstopExitTermsCopy {
  heading: string;
  summary: string;
}

/**
 * Derive a whole-day queue duration from a contract-returned `Q4W.exp`
 * timestamp and the ledger timestamp at which the withdrawal was queued.
 * Returns `null` if either value is invalid or non-positive.
 */
export function deriveQueueDaysFromExpiration(
  expSeconds: number,
  queuedAtSeconds: number,
): number | null {
  if (!Number.isFinite(expSeconds) || !Number.isFinite(queuedAtSeconds)) return null;
  const delta = expSeconds - queuedAtSeconds;
  if (delta <= 0) return null;
  const days = Math.round(delta / 86_400);
  return days > 0 ? days : null;
}

/**
 * Build the exit-terms copy shown before a user confirms a backstop deposit.
 *
 * When `queueDays` was read from the contract (for example from a simulated
 * `queue_withdrawal` response), it states that exact duration. When `queueDays`
 * is not known from the contract (`null` / `undefined`), it states the protocol
 * queue rule honestly without inventing a day count or asserting unverified
 * contract behaviour.
 */
export function backstopExitTerms(queueDays?: number | null): BackstopExitTermsCopy {
  const validDays =
    typeof queueDays === 'number' && Number.isFinite(queueDays) && queueDays > 0
      ? Math.round(queueDays)
      : null;

  if (validDays !== null) {
    const unit = validDays === 1 ? 'day' : 'days';
    return {
      heading: `${validDays}-day protocol withdrawal queue`,
      summary: `Withdrawals wait ${validDays} ${unit} in Blend's protocol queue before they can be claimed. This queue is enforced by the Blend backstop contract, not Veil.`,
    };
  }

  return {
    heading: 'Protocol withdrawal queue',
    summary:
      "Withdrawals wait in Blend's protocol queue until the maturity date set by the contract. This queue is enforced by the Blend backstop contract, not Veil.",
  };
}

/**
 * Contract-read state used to render truthful facts while a backstop withdrawal
 * is queued. Every field maps directly to a value read from the chain.
 */
export interface BackstopContractFacts {
  /** Whether the backstop pool has an active emissions entry (`backstopPool.emissions !== undefined`). */
  emissionsActive?: boolean;
  /** Pool's `bstop_rate` (`u32`, 7-decimal fixed-point) from `PoolMetadata.backstopRate`. */
  poolBackstopRate?: number;
  /** Pool's status code (`u32`) from `PoolMetadata.status` (0–1 active, 2–3 on-ice, 4–5 frozen). */
  poolStatus?: number;
}

/**
 * Fixed-point scale of `PoolMetadata.backstopRate` (`bstop_rate` in the Blend
 * pool contract is a `u32` with 7 decimals, i.e. `10_000_000` = 100%).
 */
export const BACKSTOP_RATE_SCALE = 10_000_000;

/**
 * Format `PoolMetadata.backstopRate` (a 7-decimal fixed-point `u32` from the
 * Blend pool contract, e.g. `1_000_000` = `10%`). Always divides by
 * `BACKSTOP_RATE_SCALE` rather than guessing the scale from the value.
 */
export function formatBackstopRate(rateScaled7: number): string | null {
  if (!Number.isInteger(rateScaled7) || rateScaled7 < 0 || rateScaled7 > BACKSTOP_RATE_SCALE) {
    return null;
  }
  const pct = (rateScaled7 / BACKSTOP_RATE_SCALE) * 100;
  const formatted = Number(pct.toFixed(5));
  return `${formatted}%`;
}

/** Label for `PoolMetadata.status` matching Blend's pool status codes. */
export function formatPoolStatus(status: number): string | null {
  if (!Number.isInteger(status) || status < 0) return null;
  if (status === 0 || status === 1) return 'active';
  if (status === 2 || status === 3) return 'on-ice';
  if (status === 4 || status === 5) return 'frozen';
  return `status ${status}`;
}

/**
 * Build plain-language lines for a queued withdrawal strictly from values read
 * off-chain/on-chain from the contract. Omits any fact whose underlying field
 * was not read, and never speculates about borrower interest accrual.
 */
export function describeQueuedContractFacts(facts?: BackstopContractFacts): string[] {
  if (!facts) return [];

  const lines: string[] = [];

  if (typeof facts.emissionsActive === 'boolean') {
    lines.push(
      facts.emissionsActive
        ? 'Backstop emissions are active on this pool.'
        : 'Backstop emissions are not active on this pool.',
    );
  }

  if (typeof facts.poolStatus === 'number') {
    const label = formatPoolStatus(facts.poolStatus);
    if (label !== null) {
      lines.push(`Pool status: ${label}.`);
    }
  }

  if (typeof facts.poolBackstopRate === 'number') {
    const formatted = formatBackstopRate(facts.poolBackstopRate);
    if (formatted !== null) {
      lines.push(`Pool backstop rate: ${formatted}.`);
    }
  }

  return lines;
}

/** Reversible-sounding copy for `cancel_withdrawal()`. */
export const BACKSTOP_CANCEL_COPY = {
  actionLabel: 'Cancel withdrawal and put back',
  helper: 'Returns these queued shares to the backstop.',
} as const;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const STROOPS_PER_TOKEN = 10_000_000n;

/**
 * Parse and format an integer stroops string (7 decimals) into a human-readable
 * token amount with up to 4 decimal places.
 *
 * Returns `null` when the string is empty, negative, or otherwise unparseable
 * so callers never silently display `"0"` for corrupt or missing data.
 */
export function formatBackstopAmount(stroops: string): string | null {
  const trimmed = stroops.trim();
  if (!/^\d+$/.test(trimmed)) return null;

  const value = BigInt(trimmed);
  const whole = value / STROOPS_PER_TOKEN;
  const fracRaw = (value % STROOPS_PER_TOKEN).toString().padStart(7, '0');
  const truncated4 = fracRaw.slice(0, 4).replace(/0+$/, '');
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  return truncated4 ? `${wholeFormatted}.${truncated4}` : wholeFormatted;
}

export type BackstopQueueStatus = 'queued' | 'matured';

export interface BackstopQueuedWithdrawal {
  /** Stable identifier for this queue entry. */
  id: string;
  poolId: string;
  poolName: string;
  backstopId: string;
  /** Backstop shares queued for withdrawal (i128 string, 7-decimal stroops). */
  shares: string;
  /** Estimated backstop LP token value (stroops string). */
  tokens: string;
  /**
   * Unix timestamp in seconds read directly from the contract's `Q4W.exp`
   * entry, or `null` if the caller only has an already-unlocked aggregate
   * without an expiration timestamp (never invented from `now`).
   */
  availableAt: number | null;
  /** Contract-read pool facts used to describe what was read from the chain. */
  contractFacts?: BackstopContractFacts;
}

export interface BackstopPosition {
  poolId: string;
  poolName: string;
  backstopId: string;
  /** Active (non-queued) backstop shares (stroops string). */
  shares: string;
  /** Estimated active backstop LP token value (stroops string). */
  tokens: string;
  /** Queued withdrawals (both waiting and matured), with maturity dates from `Q4W.exp`. */
  queuedWithdrawals: BackstopQueuedWithdrawal[];
  /** Contract-read pool metadata facts for this backstop. */
  contractFacts: BackstopContractFacts;
}

/**
 * Whether a queued withdrawal is still waiting or has matured and can be
 * claimed. An entry with `availableAt === null` represents an already-unlocked
 * contract balance whose `exp` is no longer tracked, so it is `'matured'`.
 */
export function getQueueStatus(
  entry: Pick<BackstopQueuedWithdrawal, 'availableAt'>,
  nowSeconds: number = Math.floor(Date.now() / 1_000),
): BackstopQueueStatus {
  if (entry.availableAt === null) return 'matured';
  return nowSeconds >= entry.availableAt ? 'matured' : 'queued';
}

/**
 * Format a unix timestamp (seconds) as a human-plannable absolute calendar date
 * such as `"19 November"` (or `"6 January 2027"` when the date falls in a
 * different year than `nowSeconds`).
 *
 * Uses explicit month names rather than `Intl.DateTimeFormat` so formatting is
 * identical across Hermes, Android, iOS, and Jest regardless of device locale
 * data.
 */
export function formatCalendarDate(
  timestampSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1_000),
): string {
  const target = new Date(timestampSeconds * 1_000);
  const now = new Date(nowSeconds * 1_000);
  const day = target.getUTCDate();
  const month = MONTHS[target.getUTCMonth()];
  if (target.getUTCFullYear() !== now.getUTCFullYear()) {
    return `${day} ${month} ${target.getUTCFullYear()}`;
  }
  return `${day} ${month}`;
}

/**
 * Absolute availability label for a queued withdrawal — e.g.
 * `"Available 19 November"`. Never returns a relative day countdown.
 */
export function formatAvailableDate(
  availableAtSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1_000),
): string {
  return `Available ${formatCalendarDate(availableAtSeconds, nowSeconds)}`;
}

/**
 * Absolute label once a queued withdrawal has matured — e.g.
 * `"Available since 19 November"`.
 */
export function formatMaturedDate(
  availableAtSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1_000),
): string {
  return `Available since ${formatCalendarDate(availableAtSeconds, nowSeconds)}`;
}

/**
 * Pure state transition helper for cancelling a queued withdrawal.
 *
 * Moves the cancelled entry's shares and tokens back into the active position
 * and removes the entry from `queuedWithdrawals`.
 */
export function applyWithdrawalCancellation(
  position: BackstopPosition,
  withdrawalId: string,
): BackstopPosition {
  const target = position.queuedWithdrawals.find((entry) => entry.id === withdrawalId);
  if (!target) return position;

  const nextShares = BigInt(position.shares) + BigInt(target.shares);
  const nextTokens = BigInt(position.tokens) + BigInt(target.tokens);
  const remaining = position.queuedWithdrawals.filter((entry) => entry.id !== withdrawalId);

  return {
    ...position,
    shares: nextShares.toString(),
    tokens: nextTokens.toString(),
    queuedWithdrawals: remaining,
  };
}

// ── Read-only Blend backstop loader ─────────────────────────────────────────

function blendNet(): Network {
  const net = getNetwork();
  return { rpc: net.rpcUrl, passphrase: net.networkPassphrase };
}

/**
 * Load a user's active backstop position and queued withdrawals for a specific
 * Blend pool.
 *
 * - Passes `timestamp = 0` to `BackstopPoolUser.load` so the SDK preserves the
 *   actual on-chain `Q4W.exp` timestamp for both queued and matured entries
 *   rather than collapsing matured entries into an undated `unlockedQ4W` sum.
 * - Never swallows RPC/contract errors into `null`: failures propagate so the
 *   caller can surface a read error instead of showing "no position".
 * - Returns `null` ONLY when the contract read succeeded and the user has zero
 *   active shares and zero queued withdrawals.
 */
export async function loadBackstopPosition(
  poolId: string,
  userAddress: string,
): Promise<BackstopPosition | null> {
  const net = blendNet();
  const meta = await PoolMetadata.load(net, poolId);
  if (!meta.backstop) return null;

  const backstopId = meta.backstop;
  const poolName = meta.name || poolId.slice(0, 8);

  const [backstopPool, user] = await Promise.all([
    BackstopPoolV2.load(net, backstopId, poolId),
    // Pass timestamp = 0 so every Q4W entry keeps its contract-stored `exp`.
    BackstopPoolUser.load(net, backstopId, poolId, userAddress, 0),
  ]);

  const contractFacts: BackstopContractFacts = {
    emissionsActive: backstopPool.emissions !== undefined,
    poolBackstopRate: meta.backstopRate,
    poolStatus: meta.status,
  };

  const activeShares = user.balance.shares;
  const queuedWithdrawals: BackstopQueuedWithdrawal[] = user.balance.q4w.map((q4w, index) => ({
    id: `${poolId}:${q4w.exp.toString()}:${index}`,
    poolId,
    poolName,
    backstopId,
    shares: q4w.amount.toString(),
    tokens: backstopPool.sharesToBackstopTokens(q4w.amount).toString(),
    availableAt: Number(q4w.exp),
    contractFacts,
  }));

  // If a custom or mocked SDK returns an aggregate unlockedQ4W without exp,
  // preserve it with `availableAt: null` rather than inventing a date.
  if (user.balance.unlockedQ4W > 0n) {
    queuedWithdrawals.unshift({
      id: `${poolId}:unlocked`,
      poolId,
      poolName,
      backstopId,
      shares: user.balance.unlockedQ4W.toString(),
      tokens: backstopPool.sharesToBackstopTokens(user.balance.unlockedQ4W).toString(),
      availableAt: null,
      contractFacts,
    });
  }

  if (activeShares <= 0n && queuedWithdrawals.length === 0) return null;

  return {
    poolId,
    poolName,
    backstopId,
    shares: activeShares.toString(),
    tokens: backstopPool.sharesToBackstopTokens(activeShares).toString(),
    queuedWithdrawals,
    contractFacts,
  };
}
