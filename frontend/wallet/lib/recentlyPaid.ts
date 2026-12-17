import type { TxRecord } from '@/components/TxDetailSheet'

/**
 * Who a wallet has paid, newest first and each of them once. Taken from what it
 * has sent rather than from Contacts: someone saved but never paid is not here.
 *
 * A payment can carry Veil's own fee behind it, in the same transaction, and
 * the account that collects it is nobody the user chose to pay. The rows are
 * newest first, so the last one of a transaction is the payment itself.
 */
export function recentlyPaid(rows: readonly TxRecord[], most = 3): string[] {
  const byTransaction = new Map<string, string>()
  for (const row of rows) {
    if (row.type === 'sent') byTransaction.set(row.hash ?? row.id, row.counterparty)
  }
  return [...new Set(byTransaction.values())].slice(0, most)
}
