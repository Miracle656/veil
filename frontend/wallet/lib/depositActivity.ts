/**
 * What came in to the wallet's deposit addresses, as rows of its history
 * (lib/homeRefresh.ts), each under the name the owner gave its address.
 *
 * Horizon and the indexer tell of the same payments, and their rows do not say
 * which address was paid, so a row made here takes the place of the one it is about.
 */
import type { TxRecord } from '@/components/TxDetailSheet'

import { depositAddresses } from './depositAddresses'
import { allDepositsSeen, standingOn } from './muxedDeposits'
import { formatUnits } from './yield/units'

const isDepositRow = (row: TxRecord) => row.id.startsWith('d-')

/**
 * What this device has seen come in to the wallet's own contract and to its
 * spending account, oldest first. One to an address that is
 * not on the list has no name, and is a payment like any other.
 */
export function depositRows(wallet: string, spending: string | null): TxRecord[] {
  const list = depositAddresses(wallet)
  // Another spending account that an address stands on is not this wallet's money any more: its payments are on the list alone.
  // Those that were added up are no payment that anybody would know again.
  const deposits = allDepositsSeen(standingOn(wallet, spending, [])).deposits.filter(({ many }) => !many)
  if (deposits.length === 0) return []
  const names = new Map(list.map(({ on, id, name }) => [`${on} ${id}`, name]))
  return deposits.map(({ eventId, to, id, amount, asset, from, at, txHash }) => ({
    id: `d-${eventId}`,
    type: 'received',
    amount: formatUnits(amount),
    asset,
    counterparty: from,
    timestamp: Math.floor(new Date(at).getTime() / 1000),
    hash: txHash,
    ...(from === to && { toSelf: true }),
    ...(names.has(`${to} ${id}`) && { deposit: names.get(`${to} ${id}`) }),
  }))
}

/** The same payment, as Horizon or the indexer writes it: 7 decimals, and a token it does not know by its contract, "CABC…WXYZ". */
const samePayment = (row: TxRecord, deposit: TxRecord) =>
  row.type === 'received' &&
  row.hash === deposit.hash &&
  Number(row.amount).toFixed(7) === Number(deposit.amount).toFixed(7) &&
  (row.asset === deposit.asset || row.asset.includes('…'))

/** The Horizon operation that a deposit's row is about: Horizon's own row has it as its id. */
const operationOfRow = (deposit: TxRecord): string | null => {
  const place = /^d-(\d{1,19})-\d+$/.exec(deposit.id)
  return place && BigInt(place[1]).toString()
}

/**
 * `rows` with `deposits` in them, newest first and each payment once. One
 * transaction can hold several payments, so a deposit takes the place of one
 * row and not of every row with its hash. Horizon's row for the same operation is
 * found by its id, whatever it says: one that the person paid with another coin is a swap.
 * A contract call can have more than one row, "123" and "123.1", and its own sum tells which.
 *
 * This is done again and again on the same rows. So a deposit that is in them
 * keeps to the row it took the place of (`insteadOf`), and takes no other.
 */
export function withDeposits(rows: readonly TxRecord[], deposits: readonly TxRecord[]): TxRecord[] {
  const tookBefore = new Map(rows.filter(isDepositRow).map(({ id, insteadOf }) => [id, insteadOf]))
  const others = rows.filter((row) => !isDepositRow(row))
  const gone = new Set<string>()
  const named = deposits.map((deposit) => {
    const operation = operationOfRow(deposit)
    const ofIt = others.filter((row) => row.id.split('.')[0] === operation && !gone.has(row.id) && (row.destAsset ?? row.asset) === deposit.asset && (row.type !== 'sent' || deposit.toSelf))
    const same = ofIt.find((row) => samePayment(row, deposit)) ?? ofIt[0]
    if (same) gone.add(same.id)
    const took = tookBefore.get(deposit.id) ?? same?.id ?? others.find((row) => !gone.has(row.id) && samePayment(row, deposit))?.id
    if (took) gone.add(took)
    return took ? { ...deposit, insteadOf: took } : deposit
  })
  return [...others.filter((row) => !gone.has(row.id)), ...named].sort((a, b) => b.timestamp - a.timestamp)
}
