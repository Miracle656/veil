// Copied from frontend/wallet/lib/accountDeposits.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What came in to the addresses on a spending account (M…), read from Horizon.
 *
 * Horizon lists every payment to an account and names the number it carried, for
 * as far back as it keeps history: on mainnet about a year. So nothing is lost
 * when nobody looks for a week, as it is for a contract (lib/muxedDeposits.ts).
 *
 * How it says the number was read on testnet on 23 December 2026, with one payment
 * of each kind: `to_muxed_id` on a payment and on both path payments, `into_muxed_id`
 * on an account that is closed into this one, and `destination_muxed_id` in the
 * `asset_balance_changes` of a contract call. Always as text, so all 64 bits are
 * there. The operation that opens an account cannot carry a number at all.
 */
import { depositAssets, type KnownAsset } from './depositAddresses'
import { askHorizon, horizonLedger } from './horizonAsk'
import type { DepositsRead, MuxedDeposit, ReadOptions } from './muxedDeposits'
import { NETWORKS, type VeilNetworkName } from './network'
import { askOnce } from './rpcAsk'
import { isSpendingId } from './spendingAddress'
import { within } from './timeLimit'
import { parseUnits } from './yield/units'

/** The most Horizon gives at a time. */
const PAGE = 200
/** 40,000 payments since the last look, or since the oldest address was made. */
const MOST_PAGES = 200
/** Horizon that is this far behind the network, about two minutes, does not say what came in. */
const MOST_BEHIND = 24
/** How long the last ledgers count before they are asked for again: a page looks far more often than that. */
const TIP_COUNTS_MS = 60_000
const TIP_WAIT_MS = 4_000
/** A place this far past the network's last ledger is from before the network started again, as testnet does now and then. */
const ANOTHER_CHAIN = 1_000

/** An operation as Horizon sends it: only what is read here, and nothing in it is trusted. */
type Operation = Record<string, unknown>

/**
 * A place in the chain, as the RPC writes one: padded, so that the order of the
 * text is the order of the payments, whichever of the two it was read from.
 */
const placeOf = (operation: string, part = 0): string => `${operation.padStart(19, '0')}-${String(part).padStart(10, '0')}`
const operationAt = (place: string): string => BigInt(place.split('-')[0]).toString()
/** Everything in `ledger` and after it comes after this. */
const beforeLedger = (ledger: number): string => (BigInt(ledger) << 32n).toString()

/** One movement of money inside an operation, whichever kind that is. */
interface Movement {
  from: unknown
  to: unknown
  id: unknown
  amount: unknown
  asset: Operation
}

/** The movements in `operation` that could carry a number. The amount of a closed account is not in it, and is asked for. */
function movementsIn(operation: Operation): Movement[] {
  const { type, from, to, to_muxed_id: id, amount } = operation
  switch (type) {
    case 'payment':
    case 'path_payment_strict_receive':
    case 'path_payment_strict_send':
      return [{ from, to, id, amount, asset: operation }]
    case 'account_merge':
      return [{ from: operation.account, to: operation.into, id: operation.into_muxed_id, amount: operation.amount, asset: { asset_type: 'native' } }]
    case 'invoke_host_function': {
      const changes = Array.isArray(operation.asset_balance_changes) ? (operation.asset_balance_changes as (Operation | null)[]) : []
      return changes.map((change) => ({
        // From its own issuer an asset comes in as new.
        from: change?.type === 'transfer' ? change.from : change?.type === 'mint' ? change.asset_issuer : null,
        to: change?.to,
        id: change?.destination_muxed_id,
        amount: change?.amount,
        asset: change ?? {},
      }))
    }
    default:
      return []
  }
}

/**
 * What `operation` brought in to addresses of `account`, each once. Nothing for a
 * payment without a number, to somebody else, in an asset that is not one of
 * `assets` (by its code and its issuer), or that did not go through.
 */
export function depositsIn(operation: Operation, account: string, assets: readonly KnownAsset[]): MuxedDeposit[] {
  const { id: operationId, transaction_successful: went, transaction_hash: txHash, created_at: at } = operation
  if (went === false || typeof operationId !== 'string' || !/^\d{1,19}$/.test(operationId)) return []
  if (typeof txHash !== 'string' || typeof at !== 'string') return []
  return movementsIn(operation).flatMap(({ from, to, id, amount, asset }, part): MuxedDeposit[] => {
    if (to !== account || typeof from !== 'string') return []
    // A person can try an address of their own by paying it from the same account, and the ledger has
    // that payment with its number. Anything else that an account does with itself brought nothing in.
    if (from === account && operation.type !== 'payment') return []
    if (typeof id !== 'string' || !isSpendingId(id)) return []
    const known = assets.find((one) => one.event === (asset.asset_type === 'native' ? 'native' : `${String(asset.asset_code)}:${String(asset.asset_issuer)}`))
    const units = typeof amount === 'string' ? parseUnits(amount) : null
    if (!known || units === null || units <= 0n) return []
    return [{ eventId: placeOf(operationId, part), txHash, ledger: Number(BigInt(operationId) >> 32n), at, from, to: account, asset: known.code, amount: units, id }]
  })
}

/** The last ledger that Horizon has, and the network's own as the RPC has it. Null for one that did not say. */
interface Tips {
  horizon: number | null
  network: number | null
}
const tips: Partial<Record<VeilNetworkName, { at: number; are: Tips }>> = {}

/** Whether Horizon is far behind. When one of the two did not say, or the RPC says something else altogether as after the test network started again, Horizon is taken at its word. */
const isBehind = ({ horizon, network }: Tips): boolean => horizon !== null && network !== null && network - horizon > MOST_BEHIND

/** Both, asked for at the same moment, so that they can be compared. A Horizon that was behind is asked again at every look, so that its answer counts as soon as it can. */
async function tipsOf(network: VeilNetworkName, signal?: AbortSignal): Promise<Tips> {
  const known = tips[network]
  const age = known ? Date.now() - known.at : -1
  if (known && age >= 0 && age <= TIP_COUNTS_MS) return known.are
  const [horizon, ledger] = await Promise.all([
    within(horizonLedger(network, signal), TIP_WAIT_MS).catch(() => null),
    within(askOnce(NETWORKS[network].rpcUrl, 'getLatestLedger', {}, signal), TIP_WAIT_MS)
      .then((answer) => (answer as { sequence?: unknown } | null)?.sequence, () => null),
  ])
  const are = { horizon, network: Number.isInteger(ledger) ? Number(ledger) : null }
  if (are.horizon !== null && are.network !== null && !isBehind(are)) tips[network] = { at: Date.now(), are }
  return are
}

/** An account that was closed into this one: how much was in it is said in the effects alone. */
async function withAmount(operation: Operation, account: string, network: VeilNetworkName, signal?: AbortSignal): Promise<Operation> {
  if (operation.type !== 'account_merge' || operation.into !== account || typeof operation.into_muxed_id !== 'string') return operation
  const { body } = await askHorizon(network, `/operations/${String(operation.id)}/effects?limit=${PAGE}`, signal)
  const effect = recordsIn(body)?.find((one) => one.type === 'account_credited' && one.account === account)
  if (!effect) throw new Error('Horizon did not say how much came in.')
  return { ...operation, amount: effect.amount }
}

const recordsIn = (body: Record<string, unknown> | null): Operation[] | null => {
  const records = (body?._embedded as { records?: unknown } | undefined)?.records
  return Array.isArray(records) ? (records as Operation[]) : null
}

/**
 * Reads the deposits to addresses of the account `contract` (G…), from the first
 * ledger or from where an earlier read stopped, to what Horizon has now. As
 * readDeposits in lib/muxedDeposits.ts, which calls it. Never throws.
 */
export async function readAccountDeposits({ network, contract: account, firstLedger, after, signal, onFound }: ReadOptions): Promise<DepositsRead> {
  const assets = depositAssets(network)
  const deposits: MuxedDeposit[] = []
  let place = after ? operationAt(after) : beforeLedger(firstLedger ?? 0)
  let goneOn = false
  const result = (end: DepositsRead['end']): DepositsRead => ({ deposits, readTo: after || goneOn || end === 'all' ? placeOf(place) : null, end, forgotten: null })
  try {
    for (let pages = 0; pages < MOST_PAGES; pages++) {
      if (signal?.aborted) return result('stopped')
      const { body } = await askHorizon(network, `/accounts/${account}/payments?order=asc&limit=${PAGE}&cursor=${place}`, signal)
      // An account that is not open yet has no payments.
      const records = body === null ? [] : recordsIn(body)
      if (!records) return result('failed')
      const found: MuxedDeposit[] = []
      for (const record of records) {
        found.push(...depositsIn(await withAmount(record, account, network, signal), account, assets))
        // Only now: what could not be read is asked for again.
        if (typeof record.paging_token !== 'string' || !/^\d{1,19}$/.test(record.paging_token)) return result('failed')
        place = record.paging_token
        goneOn = true
      }
      if (found.length > 0) {
        deposits.push(...found)
        onFound?.(found)
      }
      if (records.length < PAGE) {
        const last = await tipsOf(network, signal)
        if (records.length === 0 && last.horizon !== null && Number(BigInt(place) >> 32n) > last.horizon + ANOTHER_CHAIN) {
          // The network started again since: what it has now is all new.
          place = '0'
          goneOn = true
          continue
        }
        // What Horizon does not have yet could be the very payment that somebody waits for.
        return result(isBehind(last) ? 'failed' : 'all')
      }
    }
    return result('failed')
  } catch {
    return result(signal?.aborted ? 'stopped' : 'failed')
  }
}
