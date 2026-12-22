/**
 * Reserve-aware spendable balance calculation.
 *
 * A Stellar account cannot spend down to zero: it must retain
 * (2 + subentries + sponsoring - sponsored) x the 0.5 XLM base reserve, plus
 * anything already committed as selling liabilities on the DEX.
 *
 * One account can pay the reserves of another. Entries a sponsor pays for
 * (num_sponsored) are not taken from this account's balance, and entries this
 * account pays for on behalf of others (num_sponsoring) are.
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
  /** Entries this account pays the reserve for on behalf of other accounts. Missing means 0. */
  num_sponsoring?: number;
  /** Entries of this account whose reserve a sponsor pays. Missing means 0. */
  num_sponsored?: number;
  balances?: Array<{
    asset_type?: string;
    balance?: string;
    selling_liabilities?: string;
  }>;
};

/** A count from Horizon as a whole number that is never negative; anything else is 0. */
function count(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * How many 0.5 XLM reserves the account itself has to hold:
 * 2 + subentries + sponsoring - sponsored, never below 0.
 */
function reserveEntries(account: HorizonAccountLike): number {
  const entries =
    2 + count(account.subentry_count) + count(account.num_sponsoring) - count(account.num_sponsored);
  return Math.max(0, entries);
}

/** Native XLM that can actually leave the account, as a decimal string. */
export function spendableNativeXlm(account: HorizonAccountLike): string {
  const native = (account.balances ?? []).find((b) => b.asset_type === 'native');
  if (!native?.balance) return '0';

  const balance = Number(native.balance);
  if (!Number.isFinite(balance)) return '0';

  const reserve = reserveEntries(account) * 0.5;
  const liabilities = Number(native.selling_liabilities ?? '0') || 0;

  const spendable = balance - reserve - liabilities;
  if (!(spendable > 0)) return '0';

  // Truncate rather than round: rounding up re-creates the overspend this
  // function exists to prevent. Stellar amounts carry 7 decimal places.
  return (Math.floor(spendable * 1e7) / 1e7).toFixed(7);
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
  /** Total minimum reserve: (2 + subentries + sponsoring - sponsored) * 0.5 XLM, never below 0 */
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
  const sponsoring = count(account.num_sponsoring);
  const sponsored = count(account.num_sponsored);
  const totalReserve = reserveEntries(account) * BASE_RESERVE_XLM;
  const spendable = spendableNativeXlm(account);

  let reason = '';
  if (sponsoring > 0 || sponsored > 0) {
    const entries = (n: number) => (n === 1 ? '1 entry' : `${n} entries`);
    const parts = ['1.0 XLM account base reserve'];
    if (subentries > 0) {
      parts.push(
        `${subentryReserve.toFixed(1)} XLM for ${subentries === 1 ? '1 trustline/subentry' : `${subentries} trustlines/subentries`}`,
      );
    }
    if (sponsoring > 0) {
      parts.push(
        `${(sponsoring * BASE_RESERVE_XLM).toFixed(1)} XLM for ${entries(sponsoring)} this account sponsors for other accounts`,
      );
    }
    reason = `${totalReserve.toFixed(1)} XLM locked: ${parts.join(' + ')}`;
    if (sponsored > 0) {
      reason += `, less ${(sponsored * BASE_RESERVE_XLM).toFixed(1)} XLM for ${entries(sponsored)} whose reserve a sponsor pays. A sponsor holds that part of the reserve, so it is not taken from this balance`;
    }
    reason += '.';
  } else if (subentries === 0) {
    reason = '1.0 XLM locked for account base reserve (minimum required to maintain the account on Stellar).';
  } else if (subentries === 1) {
    reason = '1.5 XLM locked: 1.0 XLM account base reserve + 0.5 XLM for 1 trustline/subentry (locked, not spent — released if removed).';
  } else {
    reason = `${totalReserve.toFixed(1)} XLM locked: 1.0 XLM account base reserve + ${subentryReserve.toFixed(1)} XLM for ${subentries} trustlines/subentries (locked, not spent — released if removed).`;
  }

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
