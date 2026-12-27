/**
 * Reserve-aware spendable balance calculation.
 *
 * A Stellar account cannot spend down to zero: it must retain (2 + subentries)
 * x the 0.5 XLM base reserve, plus anything already committed as selling
 * liabilities on the DEX.
 *
 * Ignoring that is invisible on testnet, where a Friendbot account holds
 * 10,000 XLM and the reserve is noise. On mainnet, where balances are small and
 * real, a "Max" that offers the full balance builds a transaction that cannot
 * succeed (tx_insufficient_balance) — and the user only finds out after
 * signing.
 *
 * Trustlines and data entries each add a subentry, so the reserve is read from
 * the account rather than assumed.
 */
export type HorizonAccountLike = {
  subentry_count?: number;
  /** Entries this account keeps the reserve of for others, and others keep for it. */
  num_sponsoring?: number;
  num_sponsored?: number;
  balances?: Array<{
    asset_type?: string;
    balance?: string;
    selling_liabilities?: string;
  }>;
};

/** Half an XLM, in units of seven decimals: what the network locks for each entry. */
const BASE_RESERVE = 5_000_000n;

/** A Horizon balance in units: 219686332n for "21.9686332". Anything that is not one is 0. */
function unitsOf(balance: string | undefined): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(balance ?? '');
  return match ? BigInt(match[1] + (match[2] ?? '').padEnd(7, '0')) : 0n;
}

/** The entries it keeps the reserve of: two for itself, its own, and those it keeps for others, less those others keep for it. */
const entriesKept = ({ subentry_count = 0, num_sponsoring = 0, num_sponsored = 0 }: HorizonAccountLike): number =>
  2 + subentry_count + num_sponsoring - num_sponsored;

/** Native XLM that can actually leave the account, as a decimal string. Exact: it is never more than there is, nor less. */
export function spendableNativeXlm(account: HorizonAccountLike): string {
  const native = (account.balances ?? []).find((b) => b.asset_type === 'native');
  const free = unitsOf(native?.balance) - BigInt(entriesKept(account)) * BASE_RESERVE - unitsOf(native?.selling_liabilities);
  if (free <= 0n) return '0';
  const digits = free.toString().padStart(8, '0');
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`;
}

/** Stellar base reserve per entry in XLM (0.5 XLM). */
export const BASE_RESERVE_XLM = 0.5;

/** Trustline creation reserve cost in XLM (one subentry = 0.5 XLM). */
export const TRUSTLINE_RESERVE_COST_XLM = 0.5;

/** Standard explanation of the trustline reserve requirement. */
export const TRUSTLINE_RESERVE_EXPLANATION =
  'Adding a trustline locks 0.5 XLM of your account reserve. This XLM is locked, not spent, and is released back to your available balance if the trustline is removed.';

/**
 * XLM kept free for the network fee on top of the reserve a trustline locks.
 * A trustline needs TRUSTLINE_RESERVE_COST_XLM of reserve AND must pay a fee, so
 * an account with exactly the reserve cannot submit it (tx_insufficient_balance).
 */
export const TRUSTLINE_TX_FEE_BUFFER_XLM = 0.1;

export interface TrustlineReserveImpact {
  reserveCost: number;
  currentSpendable: number;
  projectedSpendable: number;
  /** True when the account can fund the reserve and still pay the fee. */
  canAfford: boolean;
}

/**
 * Reserve cost and remaining spendable XLM before adding trustlines, so a UI can
 * show the impact up front and refuse a transaction that cannot succeed.
 */
export function calculateSpendableAfterTrustline(
  spendableXlm: string | number,
  additionalTrustlines = 1,
): TrustlineReserveImpact {
  const current = Math.max(0, Number(spendableXlm) || 0);
  const reserveCost = additionalTrustlines * TRUSTLINE_RESERVE_COST_XLM;
  const projected = Math.max(0, current - reserveCost);
  const canAfford = current >= reserveCost + TRUSTLINE_TX_FEE_BUFFER_XLM;
  return {
    reserveCost,
    currentSpendable: current,
    // Truncate, never round up: see spendableNativeXlm.
    projectedSpendable: Number((Math.floor(projected * 1e7) / 1e7).toFixed(7)),
    canAfford,
  };
}

export type AccountReserveBreakdown = {
  /** Total XLM held by the account */
  totalBalance: number;
  /** Actual subentries on the account (trustlines, signers, data entries) */
  subentries: number;
  /** Base account reserve (2 * 0.5 XLM = 1.0 XLM) */
  baseAccountReserve: number;
  /** Subentry reserve (subentries * 0.5 XLM) */
  subentryReserve: number;
  /** All that is locked: the two above, with what it keeps for others, less what others keep for it. */
  totalReserve: number;
  /** Available/spendable XLM (balance - reserve - liabilities, min 0) */
  spendable: string;
  /** Human-readable explanation of why this amount is reserved */
  reason: string;
};

/**
 * Calculates the exact reserve breakdown for a Stellar account.
 * Derived dynamically from the account's actual subentry count.
 */
export function calculateAccountReserve(account: HorizonAccountLike): AccountReserveBreakdown {
  const native = (account.balances ?? []).find((b) => b.asset_type === 'native');
  const totalBalance = native?.balance ? Number(native.balance) : 0;
  const subentries = Number(account.subentry_count ?? 0);
  const baseAccountReserve = 2 * BASE_RESERVE_XLM; // 1.0 XLM
  const subentryReserve = subentries * BASE_RESERVE_XLM; // subentries * 0.5 XLM
  const totalReserve = entriesKept(account) * BASE_RESERVE_XLM;
  const forOthers = totalReserve - baseAccountReserve - subentryReserve;
  const spendable = spendableNativeXlm(account);

  let reason = '';
  if (subentries === 0) {
    reason = '1.0 XLM locked for account base reserve (minimum required to maintain the account on Stellar).';
  } else if (subentries === 1) {
    reason = '1.5 XLM locked: 1.0 XLM account base reserve + 0.5 XLM for 1 trustline/subentry (locked, not spent — released if removed).';
  } else {
    reason = `${totalReserve.toFixed(1)} XLM locked: 1.0 XLM account base reserve + ${subentryReserve.toFixed(1)} XLM for ${subentries} trustlines/subentries (locked, not spent — released if removed).`;
  }
  if (forOthers > 0) reason += ` ${forOthers.toFixed(1)} XLM of the ${totalReserve.toFixed(1)} is kept for others.`;
  if (forOthers < 0) reason = `${totalReserve.toFixed(1)} XLM locked. Others keep ${(-forOthers).toFixed(1)} XLM more for this account.`;

  return {
    totalBalance: Number.isFinite(totalBalance) ? totalBalance : 0,
    subentries,
    baseAccountReserve,
    subentryReserve,
    totalReserve,
    spendable,
    reason,
  };
}
