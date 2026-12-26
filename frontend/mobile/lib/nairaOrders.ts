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
 * - `bankName`, `accountName`: the bank and the name it gave for the account, for the
 *   receipt of a cash-out. They stay on this phone and go with the wallet.
 * - `txHash`: the deposit transfer, when the app itself paid it
 * - `customerRef`: the wallet-derived reference needed to re-query a buy
 * - `readToken`: the cash-out order's read credential, only while it is live
 * - `arrived`: the USDC of a cash-out came in; `veilFee`: what went to Veil with it
 * - `endedAt`: when this phone first read that the order was over; `until`: until when a purchase can be paid
 *
 * ## What We MUST NEVER Store
 * No bank account number. No NIN, no BVN, no phone number, no contact details. Records
 * are rebuilt field-by-field from an allow-list, so an unexpected property on
 * an input is dropped rather than persisted.
 *
 * The read token is a credential, so it is removed the moment its order ends:
 * it reads one order's payout details and nothing else, and there is no reason
 * for a device to keep it after that.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { CASH_OUT_ORDER_TTL_SECONDS, cashOutStand, hasUsdc, isCashOutOver } from './cashOutOrderState';
import { getOrderStatus } from './offramp';
import { getOnrampStatus } from './onramp';
import { purchaseStand } from './orderStand';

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
  /** Whose account it is, by the bank's own answer. Only for a cash-out. */
  accountName?: string;
  /** The payment on the ledger: the USDC of a cash-out, when the wallet itself paid it, or the coins of a purchase that came in. */
  txHash?: string;
  /** Wallet-derived reference a pending buy is re-queried with. */
  customerRef?: string;
  /**
   * The cash-out read credential. Kept only while the order is asked about:
   * `sanitizeNairaOrder` drops it from any other record,
   * so it cannot survive an ended order even if a caller passes it back.
   */
  readToken?: string;
  /** The USDC of a cash-out came in, from here or from another wallet. */
  arrived?: boolean;
  /** The Veil fee that was signed with the payment, in the same asset. */
  veilFee?: number;
  /** When this phone first read that the order was over. */
  endedAt?: number;
  /** Until when a purchase can be paid, in Unix milliseconds. */
  until?: number;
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
  accountName?: string;
  txHash?: string;
  customerRef?: string;
  readToken?: string;
  arrived?: boolean;
  veilFee?: number;
  endedAt?: number;
  until?: number;
  [key: string]: unknown;
};

/** USDC went into this cash-out: it was paid from here, or the server said so. */
export const wentIn = (order: Pick<PersistedNairaOrder, 'txHash' | 'arrived'>): boolean => !!order.txHash || order.arrived === true;

/**
 * Nothing more can happen to it. A cash-out is over when the naira are in the account
 * or the USDC came back; a purchase when it was delivered or ended without that.
 */
export function isNairaOrderTerminal(order: Pick<PersistedNairaOrder, 'kind' | 'status' | 'txHash' | 'arrived'>): boolean {
  if (order.kind === 'cashout') return isCashOutOver(cashOutStand(order.status), wentIn(order));
  return ['done', 'returned', 'failed'].includes(purchaseStand(order.status));
}

/**
 * How long Veil asks about a cash-out whose last word may be the last for good: the bank
 * was told to pay, or the order failed with the USDC in it.
 */
export const LAST_WORD_ASKED_FOR_MS = 14 * 24 * 60 * 60_000;

/** How long Veil asks about an order that ended without a payment that anybody saw: a transfer can come late, and go back later still. */
export const LATE_ASKED_FOR_MS = 2 * 24 * 60 * 60_000;

/** A purchase whose last moment nobody wrote down is not called over before this. */
const BUY_OPEN_FOR_MS = 24 * 60 * 60_000;

/** Until when it can be paid. */
const paidUntil = ({ kind, time, until }: PersistedNairaOrder): number => until ?? time + (kind === 'cashout' ? CASH_OUT_ORDER_TTL_SECONDS * 1000 : BUY_OPEN_FOR_MS);

/** Its time to be paid is over, and nobody has seen a payment. */
export const timeIsOver = (order: PersistedNairaOrder, now = Date.now()): boolean =>
  cashOutStand(order.status) === 'waiting' && !wentIn(order) && now > paidUntil(order);

/** Whether the server is still asked about it. The website asks as long (lib/nairaOrders.ts there). */
export function isNairaOrderAsked(order: PersistedNairaOrder, now = Date.now()): boolean {
  const late = now - order.time < LATE_ASKED_FOR_MS;
  if (timeIsOver(order, now)) return late;
  if (order.kind === 'buy') {
    const stand = purchaseStand(order.status);
    return stand === 'failed' ? late : stand !== 'done' && stand !== 'returned';
  }
  const stand = cashOutStand(order.status);
  if (stand === 'paid' || stand === 'returned') return false;
  if (isNairaOrderTerminal(order)) return late;
  const mayBeLast = ['sent', 'failed', 'cancelled', 'expired'].includes(stand);
  return !mayBeLast || now - order.time < LAST_WORD_ASKED_FOR_MS;
}

/**
 * Strips everything except the receipt fields, by construction.
 *
 * The object is rebuilt key by key rather than copied and cleaned, which is the
 * property that keeps personal data out: anything not named below — an account
 * number, a NIN, a phone number — has nowhere to land.
 */
export function sanitizeNairaOrder(raw: NairaOrderInput): PersistedNairaOrder {
  const status = String(raw.status || 'pending');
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
  if (clean.kind === 'cashout' && typeof raw.accountName === 'string' && raw.accountName.trim()) {
    clean.accountName = raw.accountName.trim();
  }
  if (typeof raw.txHash === 'string' && raw.txHash.trim()) {
    clean.txHash = raw.txHash.trim();
  }
  if (typeof raw.customerRef === 'string' && raw.customerRef.trim()) {
    clean.customerRef = raw.customerRef.trim();
  }
  if (clean.kind === 'cashout' && (raw.arrived === true || hasUsdc(cashOutStand(status)))) clean.arrived = true;
  if (typeof raw.veilFee === 'number' && raw.veilFee > 0 && Number.isFinite(raw.veilFee)) clean.veilFee = raw.veilFee;
  if (typeof raw.endedAt === 'number' && Number.isFinite(raw.endedAt)) clean.endedAt = raw.endedAt;
  if (clean.kind === 'buy' && typeof raw.until === 'number' && Number.isFinite(raw.until)) clean.until = raw.until;
  // The read credential outlives nothing: an ended order is dropped here even
  // if a caller hands the token back alongside a terminal status.
  if (typeof raw.readToken === 'string' && raw.readToken.trim() && isNairaOrderAsked(clean)) {
    clean.readToken = raw.readToken.trim();
  }

  return clean;
}

/**
 * The log, newest first. Reading also prunes: a record whose status is terminal
 * but which still carries a read token (written by an old build, say) is
 * rewritten without it, so opening the log retires a stale credential.
 */
export async function getNairaOrders(kind?: NairaOrderKind): Promise<PersistedNairaOrder[]> {
  try {
    const raw = await AsyncStorage.getItem(NAIRA_ORDERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const rawList = Array.isArray(parsed) ? parsed : [];
    const list = rawList.map((item) => sanitizeNairaOrder(item as NairaOrderInput));
    if (JSON.stringify(rawList) !== JSON.stringify(list)) {
      await AsyncStorage.setItem(NAIRA_ORDERS_KEY, JSON.stringify(list)).catch(() => undefined);
    }
    const sorted = [...list].sort((a, b) => b.time - a.time);
    return kind ? sorted.filter((o) => o.kind === kind) : sorted;
  } catch (err) {
    console.warn('[nairaOrders] failed to read stored naira orders:', err);
    return [];
  }
}

/** One change of the log after the other: two at once would each write over what the other wrote. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const next = last.then(change, change);
  last = next.catch(() => undefined);
  return next;
}

/** The moment an order is first read as over. */
const noted = (before: PersistedNairaOrder, now: PersistedNairaOrder): PersistedNairaOrder =>
  isNairaOrderTerminal(now) && !isNairaOrderTerminal(before) ? { ...now, endedAt: Date.now() } : now;

/**
 * Upsert by kind and order id — the two rails' ids share no vocabulary, but
 * keying on the pair keeps that a coincidence rather than a load-bearing
 * assumption. Optional receipt fields (bank name, hash, token) are preserved
 * from the stored copy when the caller does not supply them.
 *
 * Storage failures are swallowed: this log is a nicety beside the backend's own
 * record of the order, and a failed write must never take the money flow down.
 */
export const saveNairaOrder = (order: NairaOrderInput): Promise<PersistedNairaOrder | null> => inTurn(() => save(order));

async function save(order: NairaOrderInput): Promise<PersistedNairaOrder | null> {
  try {
    const sanitized = sanitizeNairaOrder(order);
    const existing = await getNairaOrders();
    const index = existing.findIndex(
      (o) => o.kind === sanitized.kind && o.orderId === sanitized.orderId,
    );

    let updated: PersistedNairaOrder[];
    let saved = sanitized;
    if (index >= 0) {
      // Keep stored fields the caller did not supply. A partial save must not
      // reset status or time, and re-sanitizing drops the read token if the
      // merged status is terminal.
      saved = noted(existing[index], sanitizeNairaOrder({
        ...existing[index],
        ...sanitized,
        status: !order.status ? existing[index].status : sanitized.status,
        amountNGN: sanitized.amountNGN || existing[index].amountNGN,
        time:
          typeof order.time === 'number' && !Number.isNaN(order.time)
            ? sanitized.time
            : existing[index].time,
      }));
      updated = [...existing];
      updated[index] = saved;
    } else {
      updated = [sanitized, ...existing].slice(0, MAX_NAIRA_ORDERS);
    }

    await AsyncStorage.setItem(NAIRA_ORDERS_KEY, JSON.stringify(updated));
    return saved;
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
export const updateNairaOrder = (kind: NairaOrderKind, orderId: string, patch: NairaOrderPatch): Promise<PersistedNairaOrder | null> =>
  inTurn(() => update(kind, orderId, patch));

async function update(kind: NairaOrderKind, orderId: string, patch: NairaOrderPatch): Promise<PersistedNairaOrder | null> {
  try {
    const existing = await getNairaOrders();
    const index = existing.findIndex((o) => o.kind === kind && o.orderId === orderId);
    if (index < 0) return null;

    const current = existing[index];
    const updated: PersistedNairaOrder = {
      ...current,
      ...(patch.status ? { status: String(patch.status) } : {}),
      ...(patch.amountNGN !== undefined && Number.isFinite(patch.amountNGN)
        ? { amountNGN: patch.amountNGN }
        : {}),
      ...(patch.amountCrypto !== undefined && Number.isFinite(patch.amountCrypto)
        ? { amountCrypto: patch.amountCrypto }
        : {}),
      ...(patch.txHash !== undefined && patch.txHash ? { txHash: String(patch.txHash) } : {}),
    };
    // Re-sanitized so an ended order loses its read token here too.
    existing[index] = noted(current, sanitizeNairaOrder(updated as NairaOrderInput));
    await AsyncStorage.setItem(NAIRA_ORDERS_KEY, JSON.stringify(existing));
    return existing[index];
  } catch (err) {
    console.warn('[nairaOrders] failed to update naira order:', err);
    return null;
  }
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
    const pending = orders.filter((o) => isNairaOrderAsked(o));

    for (const order of pending) {
      try {
        if (order.kind === 'cashout') {
          const s = await fetchOfframp(order.orderId, order.readToken);
          const patch: NairaOrderPatch = { status: s.status };
          // What was really paid takes the place of what was asked for. An answer without a sum says nothing of it.
          if (s.amountNGN > 0) patch.amountNGN = s.amountNGN;
          if (s.amountStableCoin > 0) patch.amountCrypto = s.amountStableCoin;
          await updateNairaOrder('cashout', order.orderId, patch);
        } else {
          if (!order.customerRef) continue;
          const s = await fetchOnramp(order.customerRef, order.orderId);
          // The phone knows when the time of an order is over. That the server still waits is no news.
          if (cashOutStand(order.status) === 'expired' && ['waiting', 'unknown'].includes(cashOutStand(s.status))) continue;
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
