/**
 * A local log of naira orders — cash-outs and buys — so a finished order is
 * still a fact the app can show after its screen is gone.
 *
 * ## The Problem
 * The history list is built from the chain, and a naira order is mostly not on
 * the chain. A cash-out is an order with the payout provider plus one USDC
 * transfer, so the best the history could say was "Sent 5.4 USDC" to an
 * address the user has never seen — no naira amount, no bank, no status. A
 * buy never touches the wallet's keys at all. Both flows also deleted their
 * one in-flight pointer the moment the order ended, so there was nothing left
 * to list even in principle.
 *
 * `lib/billOrders.ts` already solved this for bills: persist a bounded,
 * sanitized record per order, and re-check anything not finished when the
 * list is next opened. This module is that pattern for the two rails bills do
 * not cover.
 *
 * ## What We Store
 * - `kind`: 'cashout' (crypto -> naira) or 'buy' (naira -> crypto)
 * - `orderId`, `amountNGN`, `amountCrypto`, `asset`, `status`, `time`
 * - `bankName`: the bank's name only — enough for a receipt
 * - `txHash`: the deposit transfer, when the app itself paid it
 * - `customerRef`: the wallet-derived reference needed to re-query a buy
 * - `readToken`: the cash-out order's read credential, only while it is live
 *
 * ## What We MUST NEVER Store
 * No bank account number and no account holder name: the bank's name is enough
 * for a receipt. No NIN, no BVN, no phone number, no contact details. Records
 * are rebuilt field-by-field from an allow-list, so an unexpected property on
 * an input is dropped rather than persisted.
 *
 * The read token is a credential, so it is removed the moment its order ends:
 * it reads one order's payout details and nothing else, and there is no reason
 * for a device to keep it after that.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { getOrderStatus } from './offramp';
import { classifyBillStatus, getOnrampStatus } from './onramp';

/** AsyncStorage key holding the naira order log. Wallet-derived: cleared on reset. */
export const NAIRA_ORDERS_KEY = 'veil_naira_orders';
export const MAX_NAIRA_ORDERS = 50;

export type NairaOrderKind = 'cashout' | 'buy';

export interface PersistedNairaOrder {
  kind: NairaOrderKind;
  orderId: string;
  amountNGN: number;
  amountCrypto?: number;
  asset: string;
  status: string;
  time: number;
  /** The bank paid out to / paid from — its name only, never its account. */
  bankName?: string;
  /** Deposit transfer hash, when the wallet itself paid it. */
  txHash?: string;
  /** Wallet-derived reference a pending buy is re-queried with. */
  customerRef?: string;
  /**
   * The cash-out read credential. Kept only while the order is unfinished:
   * `sanitizeNairaOrder` drops it from any record whose status is terminal,
   * so it cannot survive an ended order even if a caller passes it back.
   */
  readToken?: string;
}

export type NairaOrderInput = {
  kind: NairaOrderKind;
  orderId: string;
  amountNGN: number;
  amountCrypto?: number;
  asset?: string;
  status?: string;
  time?: number;
  bankName?: string;
  txHash?: string;
  customerRef?: string;
  readToken?: string;
  [key: string]: unknown;
};

/** Terminal by the same vocabulary both rails use — reuse bills' classifier. */
export function isNairaOrderTerminal(status: string): boolean {
  return classifyBillStatus(status) !== 'pending';
}

/**
 * Strips everything except the receipt fields, by construction.
 *
 * The object is rebuilt key by key rather than copied and cleaned, which is the
 * property that keeps personal data out: anything not named below — an account
 * number, an account holder's name, a NIN, a phone number — has nowhere to land.
 */
export function sanitizeNairaOrder(raw: NairaOrderInput): PersistedNairaOrder {
  const status = String(raw.status ?? 'pending');
  const clean: PersistedNairaOrder = {
    kind: raw.kind === 'buy' ? 'buy' : 'cashout',
    orderId: String(raw.orderId),
    amountNGN: Number.isFinite(Number(raw.amountNGN)) ? Number(raw.amountNGN) : 0,
    asset: String(raw.asset ?? 'usdc').toLowerCase(),
    status,
    time: typeof raw.time === 'number' && !Number.isNaN(raw.time) ? raw.time : Date.now(),
  };

  if (
    raw.amountCrypto !== undefined &&
    typeof raw.amountCrypto === 'number' &&
    !Number.isNaN(raw.amountCrypto)
  ) {
    clean.amountCrypto = raw.amountCrypto;
  }
  if (typeof raw.bankName === 'string' && raw.bankName.trim()) {
    clean.bankName = raw.bankName.trim();
  }
  if (typeof raw.txHash === 'string' && raw.txHash.trim()) {
    clean.txHash = raw.txHash.trim();
  }
  if (typeof raw.customerRef === 'string' && raw.customerRef.trim()) {
    clean.customerRef = raw.customerRef.trim();
  }
  // The read credential outlives nothing: an ended order is dropped here even
  // if a caller hands the token back alongside a terminal status.
  if (typeof raw.readToken === 'string' && raw.readToken.trim() && !isNairaOrderTerminal(status)) {
    clean.readToken = raw.readToken.trim();
  }

  return clean;
}

async function readRawOrders(): Promise<unknown[]> {
  const raw = await AsyncStorage.getItem(NAIRA_ORDERS_KEY);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [];
}

/**
 * The log, newest first. Reading also prunes: a record whose status is terminal
 * but which still carries a read token (written by a build that predates this
 * rule, say) is rewritten without it, so opening the log is itself enough to
 * retire a credential that should already be gone.
 */
export async function getNairaOrders(kind?: NairaOrderKind): Promise<PersistedNairaOrder[]> {
  try {
    const rawList = await readRawOrders();
    const list = rawList.map((item) => sanitizeNairaOrder(item as NairaOrderInput));
    // `.length` is not enough to detect a pruned token — compare the strings.
    const pruned = await AsyncStorage.getItem(NAIRA_ORDERS_KEY);
    const nextJson = JSON.stringify(list);
    if (pruned !== nextJson && Array.isArray(rawList) && rawList.length === list.length) {
      // Only rewrite for the sanitized shape; a size change means a new record
      // raced us, and the next read will settle it.
      const before = JSON.stringify(rawList);
      if (before !== nextJson) {
        await AsyncStorage.setItem(NAIRA_ORDERS_KEY, nextJson).catch(() => undefined);
      }
    }
    const sorted = [...list].sort((a, b) => b.time - a.time);
    return kind ? sorted.filter((o) => o.kind === kind) : sorted;
  } catch (err) {
    console.warn('[nairaOrders] failed to read stored naira orders:', err);
    return [];
  }
}

/**
 * Upsert by kind and order id — the two rails' ids share no vocabulary, but
 * keying on the pair keeps that a coincidence rather than a load-bearing
 * assumption. Optional receipt fields (bank name, hash, token) are preserved
 * from the stored copy when the caller does not supply them.
 *
 * Storage failures are swallowed: this log is a nicety beside the backend's own
 * record of the order, and a failed write must never take the money flow down.
 */
export async function saveNairaOrder(order: NairaOrderInput): Promise<PersistedNairaOrder | null> {
  try {
    const sanitized = sanitizeNairaOrder(order);
    const existing = await getNairaOrders();
    const index = existing.findIndex(
      (o) => o.kind === sanitized.kind && o.orderId === sanitized.orderId,
    );

    let updated: PersistedNairaOrder[];
    if (index >= 0) {
      const merged: PersistedNairaOrder = {
        ...existing[index],
        ...sanitized,
        // A partial save must not reset the stored status or time to defaults.
        status: order.status === undefined ? existing[index].status : sanitized.status,
        time:
          typeof order.time === 'number' && !Number.isNaN(order.time)
            ? sanitized.time
            : existing[index].time,
      };
      if (sanitized.bankName === undefined && existing[index].bankName) {
        merged.bankName = existing[index].bankName;
      }
      if (sanitized.txHash === undefined && existing[index].txHash) {
        merged.txHash = existing[index].txHash;
      }
      if (sanitized.customerRef === undefined && existing[index].customerRef) {
        merged.customerRef = existing[index].customerRef;
      }
      if (sanitized.readToken === undefined && existing[index].readToken) {
        merged.readToken = existing[index].readToken;
      }
      updated = [...existing];
      updated[index] = merged;
    } else {
      updated = [sanitized, ...existing].slice(0, MAX_NAIRA_ORDERS);
    }

    await AsyncStorage.setItem(NAIRA_ORDERS_KEY, JSON.stringify(updated));
    return sanitized;
  } catch (err) {
    console.warn('[nairaOrders] failed to save naira order:', err);
    return null;
  }
}

export interface NairaOrderPatch {
  status?: string;
  amountNGN?: number;
  amountCrypto?: number;
  txHash?: string;
}

/** Patch a stored order — a status tick, settled figures, a paid deposit hash. */
export async function updateNairaOrder(
  kind: NairaOrderKind,
  orderId: string,
  patch: NairaOrderPatch,
): Promise<PersistedNairaOrder | null> {
  try {
    const existing = await getNairaOrders();
    const index = existing.findIndex((o) => o.kind === kind && o.orderId === orderId);
    if (index < 0) return null;

    const current = existing[index];
    const nextStatus = patch.status !== undefined ? String(patch.status) : current.status;
    const updated: PersistedNairaOrder = {
      ...current,
      kind: current.kind,
      orderId: current.orderId,
      status: nextStatus,
      ...(patch.amountNGN !== undefined && Number.isFinite(patch.amountNGN)
        ? { amountNGN: patch.amountNGN }
        : {}),
      ...(patch.amountCrypto !== undefined && Number.isFinite(patch.amountCrypto)
        ? { amountCrypto: patch.amountCrypto }
        : {}),
      ...(patch.txHash !== undefined && patch.txHash ? { txHash: String(patch.txHash) } : {}),
    };
    // Re-sanitized so an ended order loses its read token here too.
    existing[index] = sanitizeNairaOrder(updated as NairaOrderInput);
    await AsyncStorage.setItem(NAIRA_ORDERS_KEY, JSON.stringify(existing));
    return existing[index];
  } catch (err) {
    console.warn('[nairaOrders] failed to update naira order:', err);
    return null;
  }
}

/**
 * Record an ending and retire the read credential with it.
 *
 * Called on settled, failed, refunded, expired and cancelled orders alike: the
 * log's job is an honest status, not a flattering one.
 */
export async function markNairaOrderEnded(
  kind: NairaOrderKind,
  orderId: string,
  status: string,
  patch: NairaOrderPatch = {},
): Promise<PersistedNairaOrder | null> {
  return updateNairaOrder(kind, orderId, { ...patch, status });
}

export async function getNairaOrder(
  kind: NairaOrderKind,
  orderId: string,
): Promise<PersistedNairaOrder | null> {
  const orders = await getNairaOrders();
  return orders.find((o) => o.kind === kind && o.orderId === orderId) ?? null;
}

export async function clearNairaOrders(): Promise<void> {
  await AsyncStorage.removeItem(NAIRA_ORDERS_KEY).catch(() => undefined);
}

export interface NairaRecheckOptions {
  getOfframpStatusFn?: typeof getOrderStatus;
  getOnrampStatusFn?: typeof getOnrampStatus;
}

/**
 * Re-check anything not finished, the way `recheckPendingBillOrders` does for
 * bills: an order pending when the app closed resolves on the next open of the
 * log rather than sitting on "pending" forever.
 *
 * A failed re-check leaves the stored status alone — an unreachable backend is
 * not an outcome for the order — and never throws to the caller.
 */
export async function recheckPendingNairaOrders(
  options?: NairaRecheckOptions,
): Promise<PersistedNairaOrder[]> {
  const fetchOfframp = options?.getOfframpStatusFn ?? getOrderStatus;
  const fetchOnramp = options?.getOnrampStatusFn ?? getOnrampStatus;

  try {
    const orders = await getNairaOrders();
    const pending = orders.filter((o) => !isNairaOrderTerminal(o.status));

    for (const order of pending) {
      try {
        if (order.kind === 'cashout') {
          const s = await fetchOfframp(order.orderId, order.readToken);
          const patch: NairaOrderPatch = { status: s.status };
          if (Number.isFinite(s.amountNGN)) patch.amountNGN = s.amountNGN;
          if (Number.isFinite(s.amountStableCoin)) patch.amountCrypto = s.amountStableCoin;
          await updateNairaOrder('cashout', order.orderId, patch);
        } else {
          if (!order.customerRef) continue;
          const s = await fetchOnramp(order.customerRef, order.orderId);
          await updateNairaOrder('buy', order.orderId, { status: s.status });
        }
      } catch (err) {
        console.warn(`[nairaOrders] re-check failed for order ${order.orderId}:`, err);
      }
    }

    return getNairaOrders();
  } catch (err) {
    console.warn('[nairaOrders] recheck failed:', err);
    return getNairaOrders();
  }
}
