/**
 * Persisting bill orders, retrieving prepaid tokens, and rechecking pending orders.
 *
 * ## The Problem
 * A bill is paid, a screen says it succeeded, and the user navigates away.
 * There is no record in the app. For electricity that is worse than untidy —
 * the prepaid token shown on the success screen is the thing the purchase was for,
 * and leaving the screen loses it.
 *
 * `GET /ngn/bills/:orderId` exists, so the backend can answer about an order the
 * app knows the ID of.
 *
 * ## What We Store
 * - `category`: BillCategory ('airtime', 'data', 'electricity', 'cabletv', 'betting')
 * - `identifier`: meter number, phone number, smartcard number, betting user ID
 * - `amount`: NGN amount
 * - `amountCrypto`: crypto / stablecoin amount spent
 * - `asset`: coin used ('usdc', 'xlm')
 * - `orderId`: Linq order ID
 * - `status`: 'pending', 'completed', 'failed', 'unconfirmed'
 * - `time`: Unix timestamp in ms
 * - `token`: prepaid token where one was returned (especially for electricity)
 * - `units`: units credited (e.g. '34.5 kWh')
 * - `meterType`: 'prepaid' | 'postpaid'
 * - `customerName`: verified customer name
 * - `customerRef`: Linq customer reference (needed to re-query /ngn/bills/:orderId)
 * - `provider`: e.g. 'IKEDC', 'MTN'
 * - `txHash`: the payment, once it was made; `veilFee`: what went to Veil with it
 * - `endedAt`: when this phone first read that the order was over
 *
 * ## What We MUST NEVER Store
 * No personal identity data. A meter number is a customer identifier; a NIN
 * must never appear here at all. We explicitly sanitize each record to allow only
 * the required order fields and reject any NIN or personal information.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  classifyBillStatus,
  getBillStatus,
  type BillCategory,
  type BillStatus,
} from './onramp';
import { isPurchaseOver, purchaseStand } from './orderStand';

export const BILL_ORDERS_KEY = 'veil_bill_orders';
export const MAX_BILL_ORDERS = 50;

export interface PersistedBillOrder {
  orderId: string;
  customerRef: string;
  category: BillCategory;
  provider: string;
  identifier: string;
  amount: number;
  amountCrypto?: number;
  asset: string;
  status: string;
  time: number;
  token?: string;
  units?: string;
  meterType?: 'prepaid' | 'postpaid';
  customerName?: string;
  /** The payment that left this wallet for it. */
  txHash?: string;
  /** The Veil fee that was signed with the payment, in the same asset. */
  veilFee?: number;
  /** When this phone first read that the order was over. */
  endedAt?: number;
}

export type BillOrderInput = {
  orderId: string;
  customerRef: string;
  category: BillCategory;
  provider?: string;
  identifier: string;
  amount: number;
  amountCrypto?: number;
  asset?: string;
  status?: string;
  time?: number;
  token?: string;
  prepaidToken?: string;
  units?: string;
  meterType?: 'prepaid' | 'postpaid';
  customerName?: string;
  txHash?: string;
  veilFee?: number;
  endedAt?: number;
  [key: string]: unknown;
};

/**
 * Strips any identity data or unneeded properties.
 *
 * A meter number or phone number is the customer identifier for the bill.
 * NIN, BVN, password, and sensitive identity data must NEVER be stored.
 */
export function sanitizeBillOrder(raw: BillOrderInput): PersistedBillOrder {
  const clean: PersistedBillOrder = {
    orderId: String(raw.orderId),
    customerRef: String(raw.customerRef),
    category: raw.category,
    provider: String(raw.provider ?? ''),
    identifier: String(raw.identifier),
    amount: Number(raw.amount),
    asset: String(raw.asset ?? 'usdc').toLowerCase(),
    status: String(raw.status ?? 'pending'),
    time: typeof raw.time === 'number' && !Number.isNaN(raw.time) ? raw.time : Date.now(),
  };

  if (raw.amountCrypto !== undefined && typeof raw.amountCrypto === 'number' && !Number.isNaN(raw.amountCrypto)) {
    clean.amountCrypto = raw.amountCrypto;
  }

  // Token: normalize from token or prepaidToken
  const tokenVal = raw.token ?? raw.prepaidToken;
  if (typeof tokenVal === 'string' && tokenVal.trim()) {
    clean.token = tokenVal.trim();
  }

  if (typeof raw.units === 'string' && raw.units.trim()) {
    clean.units = raw.units.trim();
  }

  if (raw.meterType === 'prepaid' || raw.meterType === 'postpaid') {
    clean.meterType = raw.meterType;
  }

  if (typeof raw.customerName === 'string' && raw.customerName.trim()) {
    clean.customerName = raw.customerName.trim();
  }

  if (typeof raw.txHash === 'string' && raw.txHash.trim()) clean.txHash = raw.txHash.trim();
  if (typeof raw.veilFee === 'number' && raw.veilFee > 0 && Number.isFinite(raw.veilFee)) clean.veilFee = raw.veilFee;
  if (typeof raw.endedAt === 'number' && Number.isFinite(raw.endedAt)) clean.endedAt = raw.endedAt;

  return clean;
}

export function isTerminalStatus(status: string): boolean {
  const outcome = classifyBillStatus(status);
  return outcome === 'done' || outcome === 'failed';
}

/** How long Veil asks about a paid order whose last word is that it failed. */
export const BILL_ASKED_FOR_MS = 14 * 24 * 60 * 60_000;

/** Whether the server is still asked about it. One that failed is, while the money that went into it is not back. */
export function isBillOrderAsked(order: PersistedBillOrder, now = Date.now()): boolean {
  if (!order.txHash) return !isTerminalStatus(order.status);
  const stand = purchaseStand(order.status);
  return !isPurchaseOver(stand, true) && (stand !== 'failed' || now - order.time < BILL_ASKED_FOR_MS);
}

/** One change of the list after the other: two at once would each write over what the other wrote. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(change: () => Promise<T>): Promise<T> {
  const next = last.then(change, change);
  last = next.catch(() => undefined);
  return next;
}

export async function getBillOrders(category?: BillCategory): Promise<PersistedBillOrder[]> {
  try {
    const raw = await AsyncStorage.getItem(BILL_ORDERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list = parsed
      .map((item) => sanitizeBillOrder(item as BillOrderInput))
      .sort((a, b) => b.time - a.time);

    return category ? list.filter((o) => o.category === category) : list;
  } catch (err) {
    console.warn('[billOrders] failed to read stored bill orders:', err);
    return [];
  }
}

export const saveBillOrder = (order: BillOrderInput): Promise<PersistedBillOrder> => inTurn(() => save(order));

async function save(order: BillOrderInput): Promise<PersistedBillOrder> {
  const sanitized = sanitizeBillOrder(order);
  const existing = await getBillOrders();
  const index = existing.findIndex((o) => o.orderId === sanitized.orderId);

  let updated: PersistedBillOrder[];
  if (index >= 0) {
    // Preserve existing token if new one not provided
    if (!sanitized.token && existing[index].token) {
      sanitized.token = existing[index].token;
    }
    if (!sanitized.units && existing[index].units) {
      sanitized.units = existing[index].units;
    }
    updated = [...existing];
    updated[index] = { ...existing[index], ...sanitized };
  } else {
    updated = [sanitized, ...existing].slice(0, MAX_BILL_ORDERS);
  }

  await AsyncStorage.setItem(BILL_ORDERS_KEY, JSON.stringify(updated));
  return sanitized;
}

export const updateBillOrderStatus = (orderId: string, status: string, token?: string, units?: string): Promise<PersistedBillOrder | null> =>
  change(orderId, { ...(status ? { status } : {}), ...(token ? { token } : {}), ...(units ? { units } : {}) });

/** The payment left this wallet: from now on it is a paid order, also after the app was closed. */
export const noteBillPaid = (orderId: string, txHash: string, veilFee?: number): Promise<PersistedBillOrder | null> =>
  change(orderId, { txHash, ...(veilFee ? { veilFee } : {}) });

/** Nothing was paid for it, so it is not something that was bought. */
export const forgetBillOrder = (orderId: string): Promise<void> =>
  inTurn(async () => {
    const existing = await getBillOrders();
    await AsyncStorage.setItem(BILL_ORDERS_KEY, JSON.stringify(existing.filter((one) => one.orderId !== orderId)));
  });

const change = (orderId: string, patch: Partial<PersistedBillOrder>): Promise<PersistedBillOrder | null> => inTurn(async () => {
  const existing = await getBillOrders();
  const index = existing.findIndex((o) => o.orderId === orderId);
  if (index < 0) return null;

  const current = existing[index];
  const updatedOrder: PersistedBillOrder = { ...current, ...patch };
  if (isPurchaseOver(purchaseStand(updatedOrder.status), true) && !current.endedAt) updatedOrder.endedAt = Date.now();

  existing[index] = updatedOrder;
  await AsyncStorage.setItem(BILL_ORDERS_KEY, JSON.stringify(existing));
  return updatedOrder;
});

export async function getBillOrder(orderId: string): Promise<PersistedBillOrder | null> {
  const orders = await getBillOrders();
  return orders.find((o) => o.orderId === orderId) ?? null;
}

/**
 * Retrieve a prepaid token for an order.
 * Returns null if the order doesn't exist or has no token.
 */
export async function retrieveBillToken(orderId: string): Promise<string | null> {
  const order = await getBillOrder(orderId);
  return order?.token ?? null;
}

export async function clearBillOrders(): Promise<void> {
  await AsyncStorage.removeItem(BILL_ORDERS_KEY);
}

export interface RecheckOptions {
  getStatusFn?: (customerRef: string, orderId: string) => Promise<BillStatus>;
}

/**
 * Re-check status for anything not in a terminal state, so an order that was
 * pending when the app closed resolves rather than staying pending forever.
 *
 * Non-terminal orders are re-checked on open.
 */
export async function recheckPendingBillOrders(
  options?: RecheckOptions,
): Promise<PersistedBillOrder[]> {
  const fetchStatus = options?.getStatusFn ?? getBillStatus;
  const orders = await getBillOrders();
  const pendingOrders = orders.filter((o) => isBillOrderAsked(o));

  if (pendingOrders.length === 0) {
    return orders;
  }

  for (const order of pendingOrders) {
    try {
      const statusRes = await fetchStatus(order.customerRef, order.orderId);
      // Written one by one, each on what is stored by then: another order may have been made meanwhile.
      await updateBillOrderStatus(order.orderId, statusRes.status, statusRes.token ?? statusRes.prepaidToken, statusRes.units);
    } catch (err) {
      console.warn(`[billOrders] re-check failed for order ${order.orderId}:`, err);
    }
  }

  return getBillOrders();
}
