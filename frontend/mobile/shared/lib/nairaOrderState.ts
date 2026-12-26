// Copied from frontend/wallet/lib/nairaOrderState.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * How an order in naira stands: the one place where the words of the service are read,
 * for a cash-out, airtime and other bills, and buying with naira. It needs nothing else,
 * so the app and the website can hold the same file.
 *
 * Whole words only: "unpaid" is not paid. What has only begun is read as begun.
 */

/** The service holds a cash-out open for ten minutes while it waits for the USDC. */
export const CASH_OUT_ORDER_TTL_SECONDS = 600

/** Seconds left to pay a cash-out, or null when nobody has said yet since when it is open. */
export function orderSecondsLeft(createdAt: number | null, now = Date.now()): number | null {
  if (createdAt === null) return null
  return Math.max(0, CASH_OUT_ORDER_TTL_SECONDS - Math.floor((now - createdAt) / 1000))
}

/**
 * How a cash-out stands, read from the word of the server.
 *
 * `waiting`: for the USDC. `bank`: the USDC came in, the naira go to the bank.
 * `sent`: the bank was told to pay; whether the naira arrived is not known.
 * `paid`: the naira are in the account. `returning` and `cancelling` have only begun,
 * `returned` and `cancelled` are done. `moving`: under way, and no more is known.
 * `unknown`: no word, or one that nobody knows. Nothing is made of it.
 */
export type CashOutStand = 'waiting' | 'bank' | 'sent' | 'paid' | 'returning' | 'returned' | 'cancelling' | 'cancelled' | 'expired' | 'failed' | 'moving' | 'unknown'

/** With one of these beside it, no other word is an ending: "refund_pending". The server reads them the same way. */
const NOT_YET = ['pending', 'processing', 'awaiting', 'waiting', 'queued', 'queue', 'initiated', 'progress', 'requested', 'worker']

/** The word that the server adds in brackets for older apps. It says nothing new. */
const FOR_OLDER_APPS = /\s*\((failed|timeout|completed)\)\s*$/i

export function cashOutStand(status: string): CashOutStand {
  const words = String(status ?? '').replace(FOR_OLDER_APPS, '').toLowerCase().split(/[^a-z]+/).filter(Boolean)
  const has = (...some: string[]) => some.some((word) => words.includes(word))
  const back = has('refund', 'refunded', 'reverse', 'reversed', 'reversal')
  const off = has('cancel', 'cancelled', 'canceled', 'cancellation')
  const failed = has('fail', 'failed', 'failure', 'reject', 'rejected', 'declined', 'error')
  if (has('partial', 'partially')) return 'moving'
  if (has('refunding', 'reversing')) return 'returning'
  if (has('cancelling', 'canceling')) return 'cancelling'
  if (has(...NOT_YET)) {
    if (back) return 'returning'
    if (off) return 'cancelling'
    if (has('bank') && has('queue', 'queued')) return 'bank'
    if (has('worker') || (has('initiated', 'awaiting', 'waiting', 'pending') && !has('settlement', 'settled', 'disbursement', 'disbursed', 'payout', 'bank'))) return 'waiting'
    return 'moving'
  }
  // "failed: account not found" failed. "not refunded" has not happened.
  if (has('not') && !failed) return has('paid', 'received', 'deposited', 'funded') ? 'waiting' : 'moving'
  // A refund that failed brought nothing back.
  if (has('refunded') || (has('refund') && !failed)) return 'returned'
  if (failed && back) return 'failed'
  if (has('expire', 'expired', 'timeout', 'timedout', 'timed')) return 'expired'
  if (back || off) return 'cancelled'
  if (failed) return 'failed'
  // Told to pay, or told that the order is complete: neither says that the naira arrived.
  if (has('disbursed', 'complete', 'completed', 'success', 'succeeded', 'successful', 'successfully', 'delivered', 'treasury')) return 'sent'
  if (has('settled')) return 'paid'
  if (has('created', 'new', 'open', 'opened', 'unpaid') && words.length <= 2) return 'waiting'
  return 'unknown'
}

/** The word itself shows that the USDC came in. */
export const hasUsdc = (stand: CashOutStand): boolean => ['bank', 'sent', 'paid', 'returning', 'returned'].includes(stand)

/**
 * Nothing further can happen, so Veil may stop asking and forget the order. While USDC
 * went into an order that failed, it can: they have to come back.
 */
export function isCashOutOver(stand: CashOutStand, usdcWentIn: boolean): boolean {
  if (stand === 'paid' || stand === 'returned') return true
  return !usdcWentIn && ['cancelled', 'expired', 'failed'].includes(stand)
}

/**
 * How something that was bought stands: airtime paid from this wallet, or XLM paid in
 * naira. The words are read as above, and only what an ending means differs: for a top-up
 * "Settled in treasury" and "disbursed" are the words of one that was delivered.
 *
 * `failed`: it ended without a delivery, and what became of the money is not said.
 */
export type PurchaseStand = 'waiting' | 'moving' | 'done' | 'returning' | 'returned' | 'cancelling' | 'failed'

export function purchaseStand(status: string): PurchaseStand {
  const stand = cashOutStand(status)
  switch (stand) {
    case 'paid':
    case 'sent':
      return 'done'
    case 'cancelled':
    case 'expired':
      return 'failed'
    case 'bank':
    case 'unknown':
      return 'moving'
    default:
      return stand
  }
}

/** The same, for a page that only asks whether it goes on. */
export function purchaseOutcome(status: string): 'done' | 'failed' | 'pending' {
  const stand = purchaseStand(status)
  return stand === 'done' ? 'done' : stand === 'failed' || stand === 'returned' ? 'failed' : 'pending'
}

/** Nothing further can happen. While money went into one that failed, it can: it has to come back. */
export const isPurchaseOver = (stand: PurchaseStand, paid: boolean): boolean => stand === 'done' || stand === 'returned' || (stand === 'failed' && !paid)

/**
 * The same in a word or two, for a list. For a cash-out "Completed" is naira in the
 * account; airtime and a purchase are complete once they were delivered.
 */
export function plainOrderStatus(status: string, kind: 'cashout' | 'buy' | 'bill'): { label: string; tone: 'done' | 'failed' | 'pending' } {
  const stand = cashOutStand(status)
  const cashOut = kind === 'cashout'
  if (stand === 'paid' || (stand === 'sent' && !cashOut)) return { label: 'Completed', tone: 'done' }
  if (stand === 'returned') return { label: 'Refunded', tone: 'failed' }
  if (stand === 'expired') return { label: 'Expired', tone: 'failed' }
  if (stand === 'cancelled') return { label: 'Cancelled', tone: 'failed' }
  if (stand === 'failed') return { label: 'Failed', tone: 'failed' }
  if (stand === 'returning') return { label: 'Being sent back', tone: 'pending' }
  if (stand === 'cancelling') return { label: 'Being cancelled', tone: 'pending' }
  if (stand === 'sent') return { label: 'Sent to the bank', tone: 'pending' }
  return { label: 'Pending', tone: 'pending' }
}
