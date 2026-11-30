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
 * - State only facts read from the contract (e.g. `q4w` emission exclusion and
 *   on-chain `PoolMetadata.status` / `PoolMetadata.backstopRate`), never
 *   unconditional promises about borrower interest.
 * - This is NOT a user-chosen savings timelock (unlike #1278): it is a protocol
 *   condition because backstop deposits may be drawn to cover pool bad debt.
 */

export interface BackstopExitTermsCopy {
  heading: string;
  summary: string;
  queueDetail: string;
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
 * queue rule honestly without inventing a day count.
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
      summary: `Your money takes ${validDays} ${unit} to come out once you request a withdrawal. This is a Blend protocol rule, not a Veil policy — backstop deposits exist to absorb bad debt in the pool if borrowers default.`,
      queueDetail:
        'While in the queue, queued shares are excluded from backstop emissions and remain in the backstop share pool until withdrawn. You can cancel a queued withdrawal at any time to return your shares to active status.',
    };
  }

  return {
    heading: 'Protocol withdrawal queue',
    summary:
      'Withdrawals do not complete immediately — they wait in Blend’s protocol withdrawal queue until the maturity date set by the contract. This is a Blend protocol rule, not a Veil policy — backstop deposits exist to absorb bad debt in the pool if borrowers default.',
    queueDetail:
      'While in the queue, queued shares are excluded from backstop emissions and remain in the backstop share pool until withdrawn. You can cancel a queued withdrawal at any time to return your shares to active status.',
  };
}

/**
 * Contract-read state used to render truthful, non-speculative facts while a
 * backstop withdrawal is queued.
 */
export interface BackstopContractFacts {
  /** Whether the backstop pool currently has active emissions configured on-chain. */
  emissionsActive?: boolean;
  /** Pool's `backstopRate` read from `PoolMetadata.backstopRate` (scaled 1e7, e.g. 0.1 = 10% or 1_000_000). */
  poolBackstopRate?: number;
  /** Pool's `status` read from `PoolMetadata.status` (0–1 active, 2–3 on-ice / borrowing paused, 4+ frozen). */
  poolStatus?: number;
}

/**
 * Format `PoolMetadata.backstopRate` for display. Blend stores `backstopRate`
 * as a 7-decimal fixed-point integer (e.g. `1_000_000` = 10%) or fractional
 * rate (`0.1` = 10%). Returns `null` if invalid.
 */
export function formatBackstopRate(rate: number): string | null {
  if (!Number.isFinite(rate) || rate < 0) return null;
  const pct = rate > 1 ? (rate / 1e7) * 100 : rate * 100;
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null;
  const rounded = Number(pct.toFixed(2));
  return `${rounded}%`;
}

/**
 * Build the two plain-language lines shown on a queued withdrawal card, stating
 * only what was read from the contract rather than asserting unsettled protocol
 * behaviour (for example, when pool borrowing is paused / on-ice).
 */
export function describeQueuedContractFacts(facts?: BackstopContractFacts): [string, string] {
  const emissionsLine =
    facts?.emissionsActive === false
      ? 'This pool currently has no active backstop emissions.'
      : 'Queued shares are excluded from backstop emissions.';

  if (typeof facts?.poolStatus === 'number' && facts.poolStatus >= 2) {
    return [
      emissionsLine,
      'Pool borrowing is currently paused on-chain; no new borrower interest is accruing while paused.',
    ];
  }

  if (typeof facts?.poolBackstopRate === 'number') {
    if (facts.poolBackstopRate === 0) {
      return [
        emissionsLine,
        'This pool routes 0% of borrower interest to the backstop.',
      ];
    }
    const formatted = formatBackstopRate(facts.poolBackstopRate);
    if (formatted !== null) {
      return [
        emissionsLine,
        `Queued shares stay in the backstop share pool (pool backstop rate: ${formatted}).`,
      ];
    }
  }

  return [
    emissionsLine,
    'Queued shares stay in the backstop share pool until withdrawn.',
  ];
}

/** Reversible-sounding copy for `cancel_withdrawal()`. */
export const BACKSTOP_CANCEL_COPY = {
  actionLabel: 'Cancel withdrawal and put back',
  helper: 'Returns your queued shares to the active backstop right away.',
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
  // Round to 4 fractional digits without converting large whole parts to Number.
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
  /** Contract-read pool facts used to describe what applies while queued. */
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
