/**
 * What came in to the wallet's deposit addresses, as rows of its history
 * (lib/homeRefresh.ts), each under the name the owner gave its address.
 *
 * The indexer tells of the same payments without saying which address was paid,
 * so a row made here takes the place of the one it is about.
 */
import type { TxRecord } from '@/components/TxDetailSheet'

import { depositAddresses } from './depositAddresses'
import { depositsSeen } from './muxedDeposits'
import { formatUnits } from './yield/units'

const isDepositRow = (row: TxRecord) => row.id.startsWith('d-')

/**
 * What this device has seen come in, oldest first. One to an address that is
 * not on the list has no name, and is a payment like any other.
 */
export function depositRows(wallet: string): TxRecord[] {
  const { deposits } = depositsSeen(wallet)
  if (deposits.length === 0) return []
  const names = new Map(depositAddresses(wallet).map((entry) => [entry.id, entry.name]))
  return deposits.map(({ eventId, id, amount, asset, from, at, txHash }) => ({
    id: `d-${eventId}`,
    type: 'received',
    amount: formatUnits(amount),
    asset,
    counterparty: from,
    timestamp: Math.floor(new Date(at).getTime() / 1000),
    hash: txHash,
    ...(names.has(id) && { deposit: names.get(id) }),
  }))
}

/** The same payment, as Horizon or the indexer writes it: 7 decimals, and a token it does not know by its contract, "CABC…WXYZ". */
const samePayment = (row: TxRecord, deposit: TxRecord) =>
  row.type === 'received' &&
  row.hash === deposit.hash &&
  Number(row.amount).toFixed(7) === Number(deposit.amount).toFixed(7) &&
  (row.asset === deposit.asset || row.asset.includes('…'))

/**
 * `rows` with `deposits` in them, newest first and each payment once. One
 * transaction can hold several payments, so a deposit takes the place of one
 * row and not of every row with its hash.
 */
export function withDeposits(rows: readonly TxRecord[], deposits: readonly TxRecord[]): TxRecord[] {
  const byHash = new Map<string | undefined, TxRecord[]>()
  for (const deposit of deposits) byHash.set(deposit.hash, [...(byHash.get(deposit.hash) ?? []), deposit])
  const others = rows.filter((row) => {
    if (isDepositRow(row)) return false
    const here = byHash.get(row.hash) ?? []
    const at = here.findIndex((deposit) => samePayment(row, deposit))
    if (at >= 0) byHash.set(row.hash, here.filter((_, i) => i !== at))
    return at < 0
  })
  return [...others, ...deposits].sort((a, b) => b.timestamp - a.timestamp)
}
