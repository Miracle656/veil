/**
 * Turns a page of Horizon OPERATIONS into the rows the history list shows.
 *
 * Operations, not payments. Horizon's payments feed leaves out
 * `invoke_host_function`, so everything the wallet contract did was missing
 * from the web history: cash-outs, sends from the wallet, swaps, and money
 * arriving from another contract. The spending account pays for those
 * transactions, so they are all in its operations feed, each with the full
 * list of balance changes.
 *
 * This is the web counterpart of `frontend/mobile/lib/horizonActivity.ts`. The
 * two apps showed different histories for the same wallet because only the
 * phone read operations.
 */
import type { TxRecord } from '@/components/TxDetailSheet'
import { encodeMuxedContract } from '@veil/muxed-contract'
import { exchangeFees, givenFor, isOwnSwap } from './exchangeFee'
import { encodeSpendingAddress, isSpendingAddress } from './spendingAddress'
import { whatMoved } from './whatMoved'

/** How many operations to ask Horizon for per page. Many yield no row. */
export const HISTORY_PAGE_SIZE = 100

/** One entry of `asset_balance_changes` on an invoke_host_function operation. */
export interface BalanceChange {
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  type?: string
  from?: string
  to?: string
  amount?: string
  /** The number of the address (W… or M…) that was paid. `to` is then its plain contract or account. */
  destination_muxed_id?: string
}

/** The fields of a Horizon operation record this file reads. */
export interface HorizonOperation {
  id: string
  type: string
  created_at: string
  transaction_hash: string
  transaction?: { memo?: string }
  // payment, path payment
  from?: string
  to?: string
  /** The address that was paid when it had a number in it (M…). `to` is then its plain account. */
  to_muxed?: string
  /** The number in it. */
  to_muxed_id?: string
  amount?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  source_amount?: string
  source_asset_type?: string
  source_asset_code?: string
  source_asset_issuer?: string
  /** Who gave what came, when a contract made the swap (lib/whatMoved.ts). */
  through?: string
  // create_account
  funder?: string
  account?: string
  starting_balance?: string
  // account_merge: `account` was closed into this one, with `amount` (lib/closedAccounts.ts)
  into?: string
  // invoke_host_function. Null when the call moved nothing.
  asset_balance_changes?: BalanceChange[] | null
}

function assetOf(type: string | undefined, code: string | undefined): string {
  return type === 'native' || !type ? 'XLM' : code ?? 'XLM'
}

export function seconds(createdAt: string): number {
  const ms = new Date(createdAt).getTime()
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0
}

/** Who was paid: the address that it was sent to, where Horizon names its number, and not the wallet or account behind it. */
function paidTo({ to, to_muxed, to_muxed_id: id }: HorizonOperation): string | undefined {
  if (to_muxed && isSpendingAddress(to_muxed)) return to_muxed
  if (!to || !id || !/^\d{1,20}$/.test(id)) return to
  try {
    if (to.startsWith('G')) return encodeSpendingAddress(to, id)
    // A wallet's number is never 0.
    return id === '0' ? to : encodeMuxedContract(to, BigInt(id))
  } catch {
    return to
  }
}

type Base = Pick<TxRecord, 'id' | 'timestamp' | 'hash'>

/** A contract call as the payments and swaps that it comes to, newest first like all the rest. The first that it did has its id. Any other operation is itself. */
function asPayments(op: HorizonOperation, mine: ReadonlySet<string>): HorizonOperation[] {
  if (op.type !== 'invoke_host_function') return [op]
  const { id, created_at, transaction_hash } = op
  const transfers = (op.asset_balance_changes ?? []).map((one): HorizonOperation => ({ ...one, id, created_at, transaction_hash, type: 'payment', to_muxed_id: one.destination_muxed_id }))
  return whatMoved(transfers, mine).map((one, i) => ({ ...one, id: i ? `${id}.${i}` : id })).reverse()
}

/**
 * Map operations, newest first as Horizon gives them, to history rows.
 *
 * `mine` is every address that counts as this wallet: the spending account
 * and the wallet contract. Direction is judged against both, so a cash-out
 * paid from the contract reads as "sent" although the spending account only
 * paid the fee.
 */
export function mapOperations(operations: HorizonOperation[], mine: Iterable<string>): TxRecord[] {
  const ours = new Set([...mine].filter(Boolean))
  const rows: TxRecord[] = []
  /** What was left in the accounts that were closed into this one, by the transaction and the account. */
  const closed = new Map<string, string>()
  const all = operations.flatMap((op) => asPayments(op, ours))
  const fees = exchangeFees([...all].reverse(), ours)
  const inTheirSwap = new Set(fees.values())

  for (const op of all) {
    if (inTheirSwap.has(op)) continue
    const base: Base = { id: op.id, timestamp: seconds(op.created_at), hash: op.transaction_hash }

    if (isOwnSwap(op, ours)) {
      const fee = fees.get(op)
      const asset = assetOf(op.source_asset_type, op.source_asset_code)
      rows.push({
        ...base,
        type: 'swapped',
        amount: givenFor(op, fee),
        asset,
        counterparty: op.through ?? 'Stellar DEX',
        destAmount: op.amount ?? '0',
        destAsset: assetOf(op.asset_type, op.asset_code),
        ...(fee && { exchangeFee: { amount: fee.amount ?? '0', asset } }),
      })
    } else if (op.type === 'payment' || op.type.startsWith('path_payment')) {
      const sent = !!op.from && ours.has(op.from)
      // A payment between two of our own addresses is not income or spending.
      if (sent && op.to && ours.has(op.to)) continue
      // By way of another coin, what left is not what arrived.
      const other = sent && op.type !== 'payment'
      rows.push({
        ...base,
        type: sent ? 'sent' : 'received',
        amount: (other ? op.source_amount : op.amount) ?? '0',
        asset: other ? assetOf(op.source_asset_type, op.source_asset_code) : assetOf(op.asset_type, op.asset_code),
        counterparty: (sent ? paidTo(op) : op.from) ?? 'unknown',
        memo: op.transaction?.memo,
      })
    } else if (op.type === 'create_account') {
      const sent = !!op.funder && ours.has(op.funder)
      rows.push({
        ...base,
        type: sent ? 'sent' : 'received',
        amount: op.starting_balance ?? '0',
        asset: 'XLM',
        counterparty: (sent ? op.account : op.funder) ?? 'unknown',
      })
    } else if (op.type === 'account_merge') {
      if (!op.amount || !op.into || !ours.has(op.into) || !op.account || ours.has(op.account)) continue
      closed.set(`${op.transaction_hash} ${op.account}`, op.amount)
      rows.push({ ...base, type: 'received', amount: op.amount, asset: 'XLM', counterparty: op.account })
    }
  }
  return closed.size ? inOneRow(rows, closed) : rows
}

const units = (amount: string) => BigInt(Math.round(Number(amount) * 1e7))

/** An account that closes into this one may have paid it XLM in the same transaction, as a money link does: that is one sum. */
function inOneRow(rows: TxRecord[], closed: Map<string, string>): TxRecord[] {
  const shown = new Map<string, TxRecord>()
  return rows.filter((row) => {
    const key = `${row.hash} ${row.counterparty}`
    if (row.type !== 'received' || row.asset !== 'XLM' || !closed.has(key)) return true
    const first = shown.get(key)
    if (!first) shown.set(key, row)
    else first.amount = (Number(units(first.amount) + units(row.amount)) / 1e7).toFixed(7)
    return !first
  })
}

/**
 * An answer without its last transaction, when it has as many operations as were asked for: it can
 * end inside that one, and half a swap cannot be told right.
 */
export function wholeOnes<T extends { transaction_hash: string }>(operations: T[], asked: number): T[] {
  const last = operations[asked - 1]?.transaction_hash
  const whole = operations.filter((op) => op.transaction_hash !== last)
  return whole.length ? whole : operations
}

/** The most rows the first load keeps. */
export const HISTORY_MAX_ROWS = 100

/**
 * Join rows read from Horizon with others: those of the indexer, and those that
 * were remembered or streamed.
 *
 * One transaction can hold several payments. A send from this wallet is two:
 * the payment itself and the Veil fee. They share a transaction hash, so the
 * hash must NOT be used to tell rows apart: doing that kept the 0.02 fee and
 * dropped the payment it belonged to. Rows are told apart by their own id.
 *
 * The indexer and Horizon can both report the same transfer, under different
 * ids. Horizon is the fuller record, so another row is kept only when
 * Horizon has nothing at all for that transaction.
 */
export function mergeHistory(horizon: TxRecord[], others: TxRecord[]): TxRecord[] {
  const seenIds = new Set<string>()
  const horizonHashes = new Set<string>()
  const rows: TxRecord[] = []

  for (const row of horizon) {
    if (seenIds.has(row.id)) continue
    seenIds.add(row.id)
    if (row.hash) horizonHashes.add(row.hash)
    rows.push(row)
  }
  for (const row of others) {
    if (seenIds.has(row.id)) continue
    if (row.hash && horizonHashes.has(row.hash)) continue
    seenIds.add(row.id)
    rows.push(row)
  }
  // Newest first. Rows of one transaction keep the order Horizon gave them.
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => b.row.timestamp - a.row.timestamp || a.index - b.index)
    .map(({ row }) => row)
}
