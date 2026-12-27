import type { TxRecord } from '@/components/TxDetailSheet'

/**
 * Who a wallet has paid, newest first and each of them once. Taken from what it
 * has sent rather than from Contacts: someone saved but never paid is not here.
 *
 * A payment can carry Veil's own fee behind it, in the same transaction, and
 * the account that collects it is nobody the user chose to pay. The rows are
 * newest first, so the last one of a transaction is the payment itself.
 *
 * The indexer (its rows are "w-…") names the wallet or the account behind an address
 * with a number in it (W…, M…), and not the address. Paid again, they would not know
 * who paid. So somebody is listed once Horizon has named them, number and all
 * (lib/walletHistory.ts).
 *
 * Where something came in the same transaction, it was a trade, with a contract mostly.
 */
export function recentlyPaid(rows: readonly TxRecord[], most = 3): string[] {
  const byTransaction = new Map<string, string>()
  const trades = new Set(rows.filter((row) => row.type === 'received').map((row) => row.hash ?? row.id))
  for (const row of rows) {
    if (row.type === 'sent' && !row.id.startsWith('w-') && !trades.has(row.hash ?? row.id)) byTransaction.set(row.hash ?? row.id, row.counterparty)
  }
  return [...new Set(byTransaction.values())].slice(0, most)
}
