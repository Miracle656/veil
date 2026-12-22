/**
 * What became of a bulk payout, kept in this browser while it runs and until
 * the person has seen it. A page that is left or loaded again part way must
 * still say which rows were paid: running the same list again pays them twice.
 */
import type { RowOutcome, WebPayoutRow } from './bulkPayoutWeb'
import { walletLocal } from './walletStorage'

export interface PayoutRecord {
  rows: WebPayoutRow[]
  /** One for each row that is over, by its number. */
  outcomes: RowOutcome[]
  /** The row being sent, from just before it is sent until its outcome is known. */
  sending: { row: number; hash: string } | null
}

const slot = (wallet: string) => `veil_bulk_payout:${wallet}`

export function readPayout(wallet: string): PayoutRecord | null {
  try {
    const kept = JSON.parse(walletLocal.getItem(slot(wallet)) ?? 'null') as PayoutRecord | null
    return Array.isArray(kept?.rows) && Array.isArray(kept.outcomes) ? kept : null
  } catch {
    return null
  }
}

/** Throws when this browser does not keep it: then nothing may be sent. */
export function keepPayout(wallet: string, record: PayoutRecord): void {
  const text = JSON.stringify(record)
  walletLocal.setItem(slot(wallet), text)
  if (walletLocal.getItem(slot(wallet)) !== text) {
    throw new Error('This browser does not let Veil keep a note of what it sends, so nothing was sent.')
  }
}

export function forgetPayout(wallet: string): void {
  walletLocal.removeItem(slot(wallet))
}

/** Said of a row that was sent and may have been paid. */
export const notConfirmedMessage = (hash: string) =>
  `Not confirmed (tx ${hash}). It may have gone through: look it up before you pay this row again.`

/** Every row with its outcome, the ones that were never sent included. */
export function payoutLines(record: PayoutRecord): (WebPayoutRow & { row: number; outcome: RowOutcome | null })[] {
  return record.rows.map((of, i) => {
    const row = i + 1
    const known = record.outcomes.find((o) => o.row === row)
    const outcome: RowOutcome | null = known
      ?? (record.sending?.row === row ? { row, status: 'failed', error: notConfirmedMessage(record.sending.hash) } : null)
    return { ...of, row, outcome }
  })
}
