/**
 * Bill order persistence, token retrieval, and status rechecking for web wallet.
 *
 * Sibling of frontend/mobile/lib/billOrders.ts.
 *
 * ## What We Store
 * - category: BillCategory ('airtime', 'data', 'electricity', 'cabletv', 'betting')
 * - identifier: phone number, meter number, smartcard number, betting user ID
 * - amount: NGN amount
 * - amountCrypto: crypto / stablecoin amount spent
 * - asset: coin used ('usdc', 'xlm')
 * - orderId: Linq order ID
 * - status: the last word of the service, as it came
 * - time: Unix timestamp in ms
 * - token: prepaid token where one was returned (especially for electricity)
 * - customerRef: Linq customer reference (needed to re-query /ngn/bills/:orderId)
 * - provider: e.g. 'MTN', 'IKEDC'
 * - txHash: the payment that left this wallet for it
 *
 * ## Privacy
 * No personal identity data. A meter number is a customer identifier; a NIN
 * must never appear here at all.
 */

import { BILL_ORDERS_KEY, walletLocal } from './walletStorage'
import { isPurchaseOver, purchaseOutcome, purchaseStand } from './nairaOrderState'
import {
  getBillStatus,
  type BillCategory,
  type BillStatus,
} from './ngn'

export { BILL_ORDERS_KEY }
export const MAX_BILL_ORDERS = 50

export interface PersistedBillOrder {
  orderId: string
  customerRef: string
  category: BillCategory
  provider: string
  identifier: string
  amount: number
  amountCrypto?: number
  asset: string
  status: string
  time: number
  token?: string
  txHash?: string
}

export type BillOrderInput = {
  orderId: string
  customerRef: string
  category: BillCategory
  provider?: string
  identifier: string
  amount: number
  amountCrypto?: number
  asset?: string
  status?: string
  time?: number
  token?: string
  prepaidToken?: string
  txHash?: string
  [key: string]: unknown
}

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
  }

  if (raw.amountCrypto !== undefined && typeof raw.amountCrypto === 'number' && !Number.isNaN(raw.amountCrypto)) {
    clean.amountCrypto = raw.amountCrypto
  }

  const tokenVal = raw.token ?? raw.prepaidToken
  if (typeof tokenVal === 'string' && tokenVal.trim()) {
    clean.token = tokenVal.trim()
  }
  if (typeof raw.txHash === 'string' && raw.txHash.trim()) clean.txHash = raw.txHash.trim()

  return clean
}

/** How long Veil asks about a paid order whose last word is that it failed. */
const FAILED_ASKED_FOR_MS = 14 * 86_400_000

/** Whether the service is still asked about it. One that failed is, while the money that went into it is not back. */
export function isBillOrderAsked(order: PersistedBillOrder, now = Date.now()): boolean {
  if (!order.txHash) return purchaseOutcome(order.status) === 'pending'
  const stand = purchaseStand(order.status)
  return !isPurchaseOver(stand, true) && (stand !== 'failed' || now - order.time < FAILED_ASKED_FOR_MS)
}

export function getBillOrders(): PersistedBillOrder[] {
  try {
    const raw = walletLocal.getItem(BILL_ORDERS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => sanitizeBillOrder(item as BillOrderInput))
      .sort((a, b) => b.time - a.time)
  } catch (err) {
    console.warn('[billOrders] failed to read stored bill orders:', err)
    return []
  }
}

export function saveBillOrder(order: BillOrderInput): PersistedBillOrder {
  const sanitized = sanitizeBillOrder(order)
  const existing = getBillOrders()
  const index = existing.findIndex((o) => o.orderId === sanitized.orderId)

  let updated: PersistedBillOrder[]
  if (index >= 0) {
    if (!sanitized.token && existing[index].token) {
      sanitized.token = existing[index].token
    }
    updated = [...existing]
    updated[index] = { ...existing[index], ...sanitized }
  } else {
    updated = [sanitized, ...existing].slice(0, MAX_BILL_ORDERS)
  }

  walletLocal.setItem(BILL_ORDERS_KEY, JSON.stringify(updated))
  return sanitized
}

export function updateBillOrderStatus(
  orderId: string,
  status: string,
  token?: string,
): PersistedBillOrder | null {
  const existing = getBillOrders()
  const index = existing.findIndex((o) => o.orderId === orderId)
  if (index < 0) return null

  const current = existing[index]
  const updatedOrder: PersistedBillOrder = {
    ...current,
    // An empty answer says nothing: the last word stays.
    ...(status ? { status } : {}),
    ...(token ? { token } : {}),
  }

  existing[index] = updatedOrder
  walletLocal.setItem(BILL_ORDERS_KEY, JSON.stringify(existing))
  return updatedOrder
}

/** The payment for it left this wallet. */
export function noteBillPaid(orderId: string, txHash: string): void {
  walletLocal.setItem(BILL_ORDERS_KEY, JSON.stringify(getBillOrders().map((one) => (one.orderId === orderId ? { ...one, txHash } : one))))
}

/** Nothing was paid for it, so it is nothing that was bought. */
export function forgetBillOrder(orderId: string): void {
  walletLocal.setItem(BILL_ORDERS_KEY, JSON.stringify(getBillOrders().filter((one) => one.orderId !== orderId)))
}

export function getBillOrder(orderId: string): PersistedBillOrder | null {
  const orders = getBillOrders()
  return orders.find((o) => o.orderId === orderId) ?? null
}

export function clearBillOrders(): void {
  walletLocal.removeItem(BILL_ORDERS_KEY)
}

export interface RecheckOptions {
  getStatusFn?: (customerRef: string, orderId: string) => Promise<BillStatus>
}

export async function recheckPendingBillOrders(
  options?: RecheckOptions,
): Promise<PersistedBillOrder[]> {
  const fetchStatus = options?.getStatusFn ?? getBillStatus
  for (const order of getBillOrders().filter((one) => isBillOrderAsked(one))) {
    try {
      const { status, token, prepaidToken } = await fetchStatus(order.customerRef, order.orderId)
      // Written one by one, each on what is stored by then: another order may have been made meanwhile.
      updateBillOrderStatus(order.orderId, status, token ?? prepaidToken)
    } catch (err) {
      console.warn(`[billOrders] re-check failed for order ${order.orderId}:`, err)
    }
  }

  return getBillOrders()
}
