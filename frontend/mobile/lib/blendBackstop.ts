import {
  BackstopPoolUser,
  BackstopPoolV1,
  BackstopPoolV2,
  PoolMetadata,
  type BackstopPool,
  type Network,
} from '@blend-capital/blend-sdk';

import { getNetwork } from './network';

/**
 * Blend backstop withdrawal queue presentation helpers and read-only contract
 * loaders for mobile.
 *
 * Blend's backstop enforces a protocol withdrawal queue:
 *   1. `queue_withdrawal` — moves shares into the queue; backstop emissions
 *      stop while queued, while the depositor's share of pool interest continues.
 *   2. Wait until the contract's `Q4W.exp` maturity timestamp (unix seconds).
 *   3. `withdraw` — claims the matured shares out of the backstop.
 *   4. `cancel_withdrawal` (`dequeueWithdrawal`) — puts queued shares back into
 *      the active backstop immediately so emissions resume.
 *
 * This module intentionally owns presentation and read-only state only — all
 * transaction building, confirmation, fee-payer checks, and signing belong to
 * the backstop mechanism (#1297 / #1355).
 *
 * This is NOT a user-chosen savings timelock (unlike the vault timelock in
 * #1278): it is a protocol condition because backstop capital may be drawn to
 * cover bad debt in the pool.
 */

export type BackstopVersion = 'V1' | 'V2';

/**
 * Protocol-enforced withdrawal queue length (`Q4W_LOCK_TIME`) by Blend backstop
 * contract version:
 *   - V2 backstop: 17 days (1,468,800 s)
 *   - V1 backstop: 21 days (1,814,400 s)
 *
 * The Blend backstop contracts compile `Q4W_LOCK_TIME` as a contract constant
 * rather than a mutable storage entry, so the contract version loaded from the
 * chain determines the queue length before a withdrawal is queued. Once queued,
 * the contract's `Q4W.exp` timestamp is always authoritative.
 */
export const BACKSTOP_QUEUE_DAYS_BY_VERSION: Record<BackstopVersion, number> = {
  V2: 17,
  V1: 21,
};

/** Return the protocol queue length in days for a loaded backstop version. */
export function queueDaysForVersion(version: BackstopVersion): number {
  return BACKSTOP_QUEUE_DAYS_BY_VERSION[version];
}

export interface BackstopExitTermsCopy {
  heading: string;
  summary: string;
  queueDetail: string;
}

/**
 * Build the exit-terms copy shown before a user confirms a backstop deposit,
 * parameterized by the queue length read from the backstop contract.
 */
export function backstopExitTerms(queueDays: number): BackstopExitTermsCopy {
  const unit = queueDays === 1 ? 'day' : 'days';
  return {
    heading: `${queueDays}-day protocol withdrawal queue`,
    summary: `Your money takes ${queueDays} ${unit} to come out once you request a withdrawal. This is a Blend protocol rule, not a Veil policy — backstop deposits exist to absorb bad debt in the pool if borrowers default.`,
    queueDetail:
      'While waiting in the queue, backstop emissions stop but your share of pool interest continues. You can cancel a queued withdrawal at any time to put your deposit back.',
  };
}

/** Two plain-language facts shown while a withdrawal is queued. */
export const BACKSTOP_QUEUED_FACTS = {
  emissionsStopped: 'Backstop emissions stopped while in the queue.',
  interestContinues: 'Your share of pool interest continues.',
} as const;

/** Reversible-sounding copy for `cancel_withdrawal()`. */
export const BACKSTOP_CANCEL_COPY = {
  actionLabel: 'Cancel withdrawal and put back',
  helper: 'Returns your deposit to the backstop right away so emissions resume.',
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
  /** Unix timestamp in seconds read from the contract's `Q4W.exp` entry. */
  availableAt: number;
}

export interface BackstopPosition {
  poolId: string;
  poolName: string;
  backstopId: string;
  /** Contract version loaded for this backstop (`V2` or `V1`). */
  version: BackstopVersion;
  /** Protocol withdrawal queue length in days for this backstop's contract version. */
  queueDays: number;
  /** Active (non-queued) backstop shares (stroops string). */
  shares: string;
  /** Estimated active backstop LP token value (stroops string). */
  tokens: string;
  /** Queued withdrawals (both waiting and matured), with maturity dates from `Q4W.exp`. */
  queuedWithdrawals: BackstopQueuedWithdrawal[];
  /** Matured shares ready to claim via `withdraw()` (stroops string). */
  unlockedShares: string;
}

export interface BackstopPoolSummary {
  poolId: string;
  poolName: string;
  backstopId: string;
  version: BackstopVersion;
  queueDays: number;
}

/** Whether a queued withdrawal is still waiting or has matured and can be claimed. */
export function getQueueStatus(
  entry: Pick<BackstopQueuedWithdrawal, 'availableAt'>,
  nowSeconds: number = Math.floor(Date.now() / 1_000),
): BackstopQueueStatus {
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
  const unlocked = BigInt(position.unlockedShares);
  const targetShares = BigInt(target.shares);
  const nextUnlocked = unlocked > targetShares ? unlocked - targetShares : 0n;

  return {
    ...position,
    shares: nextShares.toString(),
    tokens: nextTokens.toString(),
    queuedWithdrawals: remaining,
    unlockedShares: nextUnlocked.toString(),
  };
}

// ── Read-only Blend backstop loaders ────────────────────────────────────────

function blendNet(): Network {
  const net = getNetwork();
  return { rpc: net.rpcUrl, passphrase: net.networkPassphrase };
}

const DEFAULT_POOL_IDS: Record<'mainnet' | 'testnet', string> = {
  mainnet: 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD',
  testnet: '',
};

function configuredPoolIds(): string[] {
  const name = getNetwork().name;
  const perNetwork =
    name === 'mainnet'
      ? process.env.EXPO_PUBLIC_BLEND_POOL_IDS_MAINNET
      : process.env.EXPO_PUBLIC_BLEND_POOL_IDS_TESTNET;
  const configured: string =
    perNetwork?.trim() ||
    process.env.EXPO_PUBLIC_BLEND_POOL_IDS?.trim() ||
    DEFAULT_POOL_IDS[name === 'mainnet' ? 'mainnet' : 'testnet'];
  return configured
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

interface LoadedBackstopPool {
  pool: BackstopPool;
  version: BackstopVersion;
  queueDays: number;
}

async function loadBackstopPool(backstopId: string, poolId: string): Promise<LoadedBackstopPool> {
  try {
    const pool = await BackstopPoolV2.load(blendNet(), backstopId, poolId);
    return { pool, version: 'V2', queueDays: queueDaysForVersion('V2') };
  } catch {
    const pool = await BackstopPoolV1.load(blendNet(), backstopId, poolId);
    return { pool, version: 'V1', queueDays: queueDaysForVersion('V1') };
  }
}

/** Load available backstop pools and their protocol queue lengths from the chain. */
export async function loadBackstopPools(): Promise<BackstopPoolSummary[]> {
  const poolIds = configuredPoolIds();
  if (poolIds.length === 0) return [];

  const summaries = await Promise.all(
    poolIds.map(async (poolId): Promise<BackstopPoolSummary | null> => {
      try {
        const meta = await PoolMetadata.load(blendNet(), poolId);
        if (!meta.backstop) return null;
        const loaded = await loadBackstopPool(meta.backstop, poolId);
        return {
          poolId,
          poolName: meta.name || poolId.slice(0, 8),
          backstopId: meta.backstop,
          version: loaded.version,
          queueDays: loaded.queueDays,
        };
      } catch (error) {
        console.warn(`[blend-backstop] failed loading metadata for pool ${poolId}:`, error);
        return null;
      }
    }),
  );

  return summaries.filter((item): item is BackstopPoolSummary => item !== null);
}

/**
 * Load a user's active backstop positions and queued withdrawals across
 * configured pools, reading each entry's maturity timestamp directly from
 * `Q4W.exp` and the queue length from the loaded backstop contract version.
 */
export async function loadBackstopPositions(
  userAddress: string,
  nowSeconds: number = Math.floor(Date.now() / 1_000),
): Promise<BackstopPosition[]> {
  const poolIds = configuredPoolIds();
  if (poolIds.length === 0) return [];

  const positions = await Promise.all(
    poolIds.map(async (poolId): Promise<BackstopPosition | null> => {
      try {
        const meta = await PoolMetadata.load(blendNet(), poolId);
        if (!meta.backstop) return null;
        const backstopId = meta.backstop;
        const poolName = meta.name || poolId.slice(0, 8);

        const [loaded, user] = await Promise.all([
          loadBackstopPool(backstopId, poolId),
          BackstopPoolUser.load(blendNet(), backstopId, poolId, userAddress, nowSeconds),
        ]);

        const activeShares = user.balance.shares;
        const unlockedShares = user.balance.unlockedQ4W;
        const queuedWithdrawals: BackstopQueuedWithdrawal[] = user.balance.q4w.map((q4w, index) => ({
          id: `${poolId}:${q4w.exp.toString()}:${index}`,
          poolId,
          poolName,
          backstopId,
          shares: q4w.amount.toString(),
          tokens: loaded.pool.sharesToBackstopTokens(q4w.amount).toString(),
          availableAt: Number(q4w.exp),
        }));

        if (unlockedShares > 0n) {
          queuedWithdrawals.unshift({
            id: `${poolId}:unlocked`,
            poolId,
            poolName,
            backstopId,
            shares: unlockedShares.toString(),
            tokens: loaded.pool.sharesToBackstopTokens(unlockedShares).toString(),
            availableAt: nowSeconds,
          });
        }

        if (activeShares <= 0n && queuedWithdrawals.length === 0) return null;

        return {
          poolId,
          poolName,
          backstopId,
          version: loaded.version,
          queueDays: loaded.queueDays,
          shares: activeShares.toString(),
          tokens: loaded.pool.sharesToBackstopTokens(activeShares).toString(),
          queuedWithdrawals,
          unlockedShares: unlockedShares.toString(),
        };
      } catch (error) {
        console.warn(`[blend-backstop] failed loading backstop position for pool ${poolId}:`, error);
        return null;
      }
    }),
  );

  return positions.filter((item): item is BackstopPosition => item !== null);
}
