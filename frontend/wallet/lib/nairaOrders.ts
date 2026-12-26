/**
 * The cash-outs and purchases in naira that this browser made, so that one that is paid
 * stays in sight after its page is left, and is asked about until its end is known.
 * lib/billOrders.ts does the same for airtime.
 *
 * Only what a receipt needs: the name of the bank, but no account number and nobody's
 * name. The token that reads a cash-out's status is dropped with the last question.
 */
import { depositsPaidIn, depositsPaidText } from './depositsPaid'
import { cashOutStand, hasUsdc, isCashOutOver, plainOrderStatus, purchaseStand } from './nairaOrderState'
import { getNetworkName } from './network'
import { getOnrampStatus } from './ngn'
import { getOrderStatus } from './offramp'
import { NAIRA_ORDERS_KEY, walletLocal } from './walletStorage'

export type NairaOrderKind = 'cashout' | 'buy'

export interface NairaOrder {
  kind: NairaOrderKind
  /** The account that made it, G…: it is shown to no other. */
  account: string
  orderId: string
  amountNGN: number
  amountCrypto: number
  asset: string
  /** The last word of the service. */
  status: string
  /** When it was made, and until when it can be paid, in Unix milliseconds. */
  time: number
  until: number
  bankName?: string
  /** Where the USDC of a cash-out goes. */
  address?: string
  /** The payment that left this wallet for it. */
  txHash?: string
  /** Its USDC came in, from here or from another wallet. */
  arrived?: boolean
  readToken?: string
  /** What a purchase is asked about with. */
  customerRef?: string
}

const DAY_MS = 86_400_000
const KEPT = 50
/** How long one whose last word may be the last for good is asked about: the bank was told to pay, or it failed with the money in it. */
const LAST_WORD_ASKED_FOR_MS = 14 * DAY_MS
/** The same for one that ended without a payment that anybody saw. A transfer can come late. */
const UNPAID_ASKED_FOR_MS = 2 * DAY_MS

/** Money went into it: it was paid from here, or the service said so. */
export const wentIn = (order: Pick<NairaOrder, 'txHash' | 'arrived'>): boolean => !!order.txHash || order.arrived === true

/** Its time to be paid is over, and nobody has seen a payment. */
const timeIsOver = (order: NairaOrder, now: number): boolean =>
  cashOutStand(order.status) === 'waiting' && !wentIn(order) && now > order.until

/** Whether the service is still asked about it. */
export function isAsked(order: NairaOrder, now = Date.now()): boolean {
  const age = now - order.time
  if (timeIsOver(order, now)) return age < UNPAID_ASKED_FOR_MS
  if (order.kind === 'buy') {
    const stand = purchaseStand(order.status)
    return stand === 'failed' ? age < UNPAID_ASKED_FOR_MS : stand !== 'done' && stand !== 'returned'
  }
  const stand = cashOutStand(order.status)
  if (stand === 'paid' || stand === 'returned') return false
  if (isCashOutOver(stand, wentIn(order))) return age < UNPAID_ASKED_FOR_MS
  return !['sent', 'failed', 'cancelled', 'expired'].includes(stand) || age < LAST_WORD_ASKED_FOR_MS
}

/** How it stands, in a word or two. */
export const shortly = (order: NairaOrder, now = Date.now()): ReturnType<typeof plainOrderStatus> =>
  timeIsOver(order, now) ? { label: 'Expired', tone: 'failed' } : plainOrderStatus(order.status, order.kind)

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

/** Named one by one, so that nothing else is ever written down. */
function clean(raw: Partial<NairaOrder>): NairaOrder | null {
  const account = text(raw.account)
  const orderId = text(raw.orderId)
  if (!account || !orderId || (raw.kind !== 'cashout' && raw.kind !== 'buy') || !Number.isFinite(raw.time)) return null
  const status = text(raw.status) ?? 'pending'
  const order: NairaOrder = {
    kind: raw.kind,
    account,
    orderId,
    amountNGN: Number(raw.amountNGN) || 0,
    amountCrypto: Number(raw.amountCrypto) || 0,
    asset: (text(raw.asset) ?? 'usdc').toLowerCase(),
    status,
    time: raw.time!,
    until: Number.isFinite(raw.until) ? raw.until! : raw.time!,
    bankName: text(raw.bankName),
    address: text(raw.address),
    txHash: text(raw.txHash),
    customerRef: text(raw.customerRef),
    ...(raw.kind === 'cashout' && (raw.arrived === true || hasUsdc(cashOutStand(status))) && { arrived: true }),
  }
  return isAsked(order) ? { ...order, readToken: text(raw.readToken) } : order
}

function all(): NairaOrder[] {
  try {
    const list: unknown = JSON.parse(walletLocal.getItem(NAIRA_ORDERS_KEY) ?? '[]')
    return Array.isArray(list) ? list.flatMap((one) => clean((one ?? {}) as Partial<NairaOrder>) ?? []) : []
  } catch {
    return []
  }
}

/** Those of `account`, newest first. */
export const nairaOrders = (account: string | null): NairaOrder[] =>
  all().filter((one) => one.account === account).sort((a, b) => b.time - a.time)

/** Writes down what is known of an order. What is left out, or empty, stays as it was. */
export function keepNairaOrder(order: Pick<NairaOrder, 'kind' | 'account' | 'orderId'> & Partial<NairaOrder>): void {
  const list = all()
  const at = list.findIndex((one) => one.kind === order.kind && one.orderId === order.orderId && one.account === order.account)
  const known = Object.fromEntries(Object.entries(order).filter(([, value]) => value !== undefined && value !== ''))
  const next = clean({ ...list[at], ...known })
  if (!next) return
  try {
    walletLocal.setItem(NAIRA_ORDERS_KEY, JSON.stringify([next, ...list.filter((_, i) => i !== at)].sort((a, b) => b.time - a.time).slice(0, KEPT)))
  } catch {
    // The order goes on at the service all the same.
  }
}

/** Writes a payment that went through to the cash-out whose address it paid. The first one stays. */
export function noteCashOutPaid(address: string, txHash: string): void {
  if (getNetworkName() !== 'mainnet') return
  const order = all().find((one) => one.kind === 'cashout' && one.address === address)
  if (order && !order.txHash) keepNairaOrder({ kind: order.kind, account: order.account, orderId: order.orderId, txHash })
}

/** Asks about each of them whose end is not known. One that gets no answer stays as it was. */
export async function askAboutNairaOrders(account: string): Promise<NairaOrder[]> {
  for (const order of nairaOrders(account).filter((one) => isAsked(one))) {
    const { kind, orderId } = order
    // What Send paid to its address, when its page was not opened again after that.
    const paid = order.address && !order.txHash ? depositsPaidIn(depositsPaidText()).find((one) => one.address === order.address && one.is === 'landed') : undefined
    if (paid) keepNairaOrder({ kind, account, orderId, txHash: paid.hash })
    try {
      if (kind === 'buy') {
        if (!order.customerRef) continue
        const { status } = await getOnrampStatus(order.customerRef, orderId)
        keepNairaOrder({ kind, account, orderId, status })
      } else {
        const { status, amountNGN, amountStableCoin } = await getOrderStatus(orderId, order.readToken)
        // What was really paid takes the place of what was asked for.
        keepNairaOrder({ kind, account, orderId, status, amountNGN: amountNGN || undefined, amountCrypto: amountStableCoin || undefined })
      }
    } catch {
      // No answer says nothing about the order.
    }
  }
  return nairaOrders(account)
}
