/**
 * What came in to a contract's deposit addresses, read from the network.
 *
 * Only a payment's event says which address was paid: the balance goes to the
 * contract whatever the number was (CAP-84). Stellar's RPC cannot look for a
 * number, so this asks for every transfer of the known assets to the contract
 * and keeps those that carry one. The network forgets events after about 7
 * days, so a wallet's deposits are kept on this device once they were seen.
 *
 * Anybody can pay any number any amount. A deposit is a label on money that
 * came in, not proof of who sent it or why.
 *
 * Asked as plain JSON and not through the Stellar SDK, whose RPC client cannot
 * be told to stop and gives no error codes.
 */
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'

import { DEPOSIT_ASSETS, depositAssets, type AskedFor, type DepositAddress, type DepositAsset, type KnownAsset } from './depositAddresses'
import { keep, putAside, readKept } from './depositsKept'
import { NETWORKS, getNetworkName, type VeilNetworkName } from './network'

export interface MuxedDeposit {
  /** The event's id: a payment is counted once by it, however often it is read. */
  eventId: string
  txHash: string
  ledger: number
  /** When its ledger closed, ISO 8601. */
  at: string
  /** Who paid: an account (G…) or a contract (C…). */
  from: string
  asset: DepositAsset
  /** In the asset's smallest units (7 decimals). */
  amount: bigint
  /** The number of the address that was paid, as decimal text. */
  id: string
}

// ── The RPC ────────────────────────────────────────────────────────────────

const ANSWER_LIMIT_MS = 15_000
/** Tried this often before the RPC counts as down, with a wait in between that doubles. */
const TRIES = 3
const FIRST_WAIT_MS = 500
/** The RPC's own code for "that is too many ledgers to look through in one go". */
const TOO_MUCH = -32001
/** Its code for ledgers it does not have, too old or not there yet, among other things. */
const NOT_THAT = -32600

class RpcAnswered extends Error {
  constructor(readonly code: number, message: string) {
    super(message)
  }
}

/** Resolves after `ms`, or at once when told to stop. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (signal?.aborted) done()
    else signal?.addEventListener('abort', done)
  })
}

async function askOnce(url: string, method: string, params: object, signal?: AbortSignal): Promise<unknown> {
  // One of its own for each request: AbortSignal.any is missing in older browsers.
  const stop = new AbortController()
  const end = () => stop.abort()
  const timer = setTimeout(end, ANSWER_LIMIT_MS)
  signal?.addEventListener('abort', end)
  if (signal?.aborted) end()
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: stop.signal,
    })
    if (!response.ok) throw new Error(`The RPC answered ${response.status}.`)
    const { result, error } = (await response.json()) as { result?: unknown; error?: { code?: unknown; message?: unknown } }
    if (error) throw new RpcAnswered(Number(error.code), String(error.message))
    return result
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', end)
  }
}

/** An answer, tried again when none came. What the RPC refuses is not tried again: it would say the same. */
async function ask(url: string, method: string, params: object, signal?: AbortSignal): Promise<unknown> {
  for (let tries = 1; ; tries++) {
    try {
      return await askOnce(url, method, params, signal)
    } catch (error) {
      if (error instanceof RpcAnswered || tries >= TRIES || signal?.aborted) throw error
      await wait(FIRST_WAIT_MS * 2 ** (tries - 1), signal)
    }
  }
}

/** The network's last ledger, to note when an address is made. Null when it cannot be read: the address works without it. */
export async function latestLedger(network: VeilNetworkName = getNetworkName(), signal?: AbortSignal): Promise<number | null> {
  try {
    const { sequence } = (await askOnce(NETWORKS[network].rpcUrl, 'getLatestLedger', {}, signal)) as { sequence?: unknown }
    return Number.isInteger(sequence) && Number(sequence) > 0 ? Number(sequence) : null
  } catch {
    return null
  }
}

// ── One event ──────────────────────────────────────────────────────────────

/** An event as the RPC sends it. */
interface RawEvent {
  id?: unknown
  type?: unknown
  ledger?: unknown
  ledgerClosedAt?: unknown
  contractId?: unknown
  txHash?: unknown
  topic?: unknown
  value?: unknown
}

/**
 * One event as a deposit to one of `contract`'s addresses. Null for anything
 * else: a plain payment to the contract, a number that is text or bytes, a token
 * that is not one of `assets`, an event that cannot be read.
 */
export function depositIn(event: RawEvent, contract: string, assets: readonly KnownAsset[]): MuxedDeposit | null {
  try {
    const asset = assets.find((one) => one.contract === event.contractId)
    if (!asset || event.type !== 'contract' || !Array.isArray(event.topic) || event.topic.length !== 4) return null
    const [name, from, to, token] = event.topic.map((topic: string) => scValToNative(xdr.ScVal.fromXDR(topic, 'base64')) as unknown)
    if (name !== 'transfer' || to !== contract || token !== asset.event || typeof from !== 'string') return null

    const data = xdr.ScVal.fromXDR(String(event.value), 'base64')
    if (data.switch() !== xdr.ScValType.scvMap()) return null
    const field = (key: string) => data.map()?.find((entry) => scValToNative(entry.key()) === key)?.val()
    const amount = field('amount')
    const id = field('to_muxed_id')
    if (amount?.switch() !== xdr.ScValType.scvI128() || id?.switch() !== xdr.ScValType.scvU64()) return null
    const units = scValToNative(amount) as bigint
    if (units <= 0n) return null

    const { id: eventId, txHash, ledger, ledgerClosedAt: at } = event
    if (typeof eventId !== 'string' || !eventId || typeof txHash !== 'string' || !Number.isInteger(ledger) || typeof at !== 'string') return null
    return { eventId, txHash, ledger: Number(ledger), at, from, asset: asset.code, amount: units, id: String(scValToNative(id)) }
  } catch {
    return null
  }
}

/** `deposits` with `more`, each event once, oldest first. */
function together(deposits: readonly MuxedDeposit[], more: readonly MuxedDeposit[]): MuxedDeposit[] {
  const byEvent = new Map(deposits.map((deposit) => [deposit.eventId, deposit]))
  for (const deposit of more) if (!byEvent.has(deposit.eventId)) byEvent.set(deposit.eventId, deposit)
  // An event's id is its place in the chain, padded, so the order of the text is the order of the payments.
  return [...byEvent.values()].sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0))
}

// ── Reading a stretch of ledgers ───────────────────────────────────────────

const PAGE = 1_000
/** The stretch asked for after the RPC said "too much", and the shortest one worth asking for. */
const NARROW = 2_000
const NARROWEST = 60
/** The stretch grows back after each answer, up to what the RPC looks through by itself. */
const WIDEST = 10_000
/** Added to the RPC's oldest ledger: that one is gone by the time of the next question. */
const PAST_OLDEST = 2
/** A place this far past the network's last ledger is from before the network started again, as testnet does now and then. */
const ANOTHER_CHAIN = 1_000
/** More requests than a week of ledgers takes, so that an RPC that never gets to the end does not keep a page busy. */
const MOST_PAGES = 200

/** The ledger a cursor stands in: the top 32 bits of its first number. Null when it is not a cursor. */
const ledgerOf = (cursor: string): number | null => (/^\d{1,19}-\d+$/.test(cursor) ? Number(BigInt(cursor.split('-')[0]) >> 32n) : null)

/** The two ends of what the RPC has, out of its refusal of a ledger that is not between them. */
function keptBy(error: RpcAnswered): { oldest: number; latest: number } | null {
  const range = /ledger range: (\d+) - (\d+)/.exec(error.message)
  return error.code === NOT_THAT && range ? { oldest: Number(range[1]), latest: Number(range[2]) } : null
}

export interface ReadOptions {
  network: VeilNetworkName
  /** The wallet whose addresses these are, C…. */
  contract: string
  /** The first ledger to look in. None: as far back as the RPC goes. Not used when there is an `after`. */
  firstLedger?: number | null
  /** Go on from here: the `readTo` of an earlier read. */
  after?: string | null
  signal?: AbortSignal
  /** Called with what each page added, so that a screen need not wait for the last one. */
  onFound?: (found: MuxedDeposit[]) => void
}

export interface DepositsRead {
  /** What this read found, oldest first, each payment once. */
  deposits: MuxedDeposit[]
  /** Where to go on from (`after`), or null when nothing could be read. */
  readTo: string | null
  /**
   * 'all': up to the network's last ledger. 'stopped': the signal said so.
   * 'failed': the RPC was down, slow, or did not get further. What was found and
   * `readTo` are good in each case, so the next read loses nothing.
   */
  end: 'all' | 'stopped' | 'failed'
  /** The ledgers that were asked for and that the network has forgotten, first and last. Null when there are none. */
  forgotten: { from: number; to: number } | null
}

/**
 * Reads the deposits to `contract`'s addresses, from the first ledger or from
 * where an earlier read stopped, to the network's last ledger. Never throws.
 */
export async function readDeposits({ network, contract, firstLedger, after, signal, onFound }: ReadOptions): Promise<DepositsRead> {
  const url = NETWORKS[network].rpcUrl
  const assets = depositAssets(network)
  let deposits: MuxedDeposit[] = []
  let forgotten = null as DepositsRead['forgotten']
  let cursor = after && ledgerOf(after) !== null ? after : null
  let first = cursor === null ? (firstLedger ?? null) : null
  /** How many ledgers to ask for at a time. Null: as many as the RPC likes. */
  let narrow: number | null = null
  const result = (end: DepositsRead['end']): DepositsRead => ({ deposits, readTo: cursor, end, forgotten })

  try {
    const filters = [
      {
        type: 'contract',
        contractIds: assets.map((asset) => asset.contract),
        topics: [[xdr.ScVal.scvSymbol('transfer').toXDR('base64'), '*', new Address(contract).toScVal().toXDR('base64'), '*']],
      },
    ]
    if (cursor === null && first === null) {
      const { oldestLedger } = (await ask(url, 'getHealth', {}, signal)) as { oldestLedger?: unknown }
      if (!Number.isInteger(oldestLedger)) return result('failed')
      first = Number(oldestLedger) + PAST_OLDEST
    }

    for (let pages = 0; pages < MOST_PAGES; pages++) {
      if (signal?.aborted) return result('stopped')
      // A request has a cursor or a stretch, not both. So a stretch starts again
      // at the ledger the cursor is in, and what is read twice is counted once.
      const start = first ?? ledgerOf(cursor!)!
      const where =
        narrow !== null
          ? { startLedger: start, endLedger: start + narrow, pagination: { limit: PAGE } }
          : first !== null
            ? { startLedger: first, pagination: { limit: PAGE } }
            : { pagination: { limit: PAGE, cursor } }

      let page: { events?: RawEvent[]; cursor?: unknown; latestLedger?: unknown }
      try {
        page = (await ask(url, 'getEvents', { ...where, filters }, signal)) as typeof page
      } catch (error) {
        if (!(error instanceof RpcAnswered)) throw error
        if (error.code === TOO_MUCH && (narrow === null || narrow > NARROWEST)) {
          narrow = narrow === null ? NARROW : Math.max(NARROWEST, Math.floor(narrow / 4))
          continue
        }
        const range = keptBy(error)
        if (!range) throw error
        const { oldest, latest } = range
        if (start > latest && start - latest <= ANOTHER_CHAIN) {
          // Not there yet: this node is behind the one asked before. With a place
          // to go on from there is nothing new. Without one, start at its last.
          if (cursor !== null) return result('all')
          first = latest
          continue
        }
        // The ledger that a cursor stands in was read, and not those after it.
        const from = first ?? start + 1
        first = oldest + PAST_OLDEST
        if (from < first) forgotten = { from: Math.min(from, forgotten?.from ?? from), to: first - 1 }
        cursor = null
        continue
      }

      if (!Array.isArray(page?.events) || typeof page.cursor !== 'string') return result('failed')
      const reached = ledgerOf(page.cursor)
      const latest = page.latestLedger
      if (reached === null || typeof latest !== 'number') return result('failed')
      const seen = new Set(deposits.map((deposit) => deposit.eventId))
      const found = page.events
        .map((event) => depositIn(event, contract, assets))
        .filter((deposit): deposit is MuxedDeposit => deposit !== null && !seen.has(deposit.eventId))
      deposits = together(deposits, found)
      if (found.length > 0) onFound?.(together([], found))

      // A node that is behind another can answer with a place before this one: never go back.
      const further = cursor === null || page.cursor > cursor
      if (further) cursor = page.cursor
      first = null
      // A full page can end inside a ledger, and only a cursor goes on from there.
      if (page.events.length >= PAGE) narrow = null
      else if (narrow !== null) narrow = Math.min(WIDEST, narrow * 2)
      if (page.events.length < PAGE && reached >= latest) return result('all')
      // The same place again, with more to read: it will not get further by asking.
      if (!further) return result('failed')
    }
    return result('failed')
  } catch {
    return result(signal?.aborted ? 'stopped' : 'failed')
  }
}

/** How often a page that waits for a payment looks. A ledger closes about every 5 seconds. */
export const LOOK_EVERY_MS = 3_000
const LONGEST_WAIT_MS = 30_000

export interface DepositsWatched {
  /** All that came in since the first ledger, oldest first, each payment once. */
  deposits: MuxedDeposit[]
  /** False while the network cannot be read: what is shown may be missing the newest payments. */
  upToDate: boolean
  /** Payments before these ledgers' end cannot be read any more. See DepositsRead. */
  forgotten: DepositsRead['forgotten']
}

/**
 * Reads the deposits, then looks again and again until told to stop, and calls
 * `onChange` each time that something changed. For a page that waits for a
 * payment. Keeps nothing on the device.
 */
export async function watchDeposits(
  options: Omit<ReadOptions, 'signal' | 'onFound'> & { signal: AbortSignal; everyMs?: number },
  onChange: (now: DepositsWatched) => void,
): Promise<void> {
  const { signal, everyMs = LOOK_EVERY_MS, ...where } = options
  let now: DepositsWatched = { deposits: [], upToDate: false, forgotten: null }
  let { after = null } = where
  let failures = 0
  let told = false
  const change = (next: DepositsWatched) => {
    if (signal.aborted) return
    const same = told && next.upToDate === now.upToDate && next.deposits.length === now.deposits.length && next.forgotten === now.forgotten
    now = next
    told = true
    if (!same) onChange(now)
  }
  while (!signal.aborted) {
    const read = await readDeposits({
      ...where,
      after,
      signal,
      onFound: (found) => change({ ...now, deposits: together(now.deposits, found) }),
    })
    after = read.readTo ?? after
    failures = read.end === 'failed' ? failures + 1 : 0
    change({ deposits: together(now.deposits, read.deposits), upToDate: read.end === 'all', forgotten: now.forgotten ?? read.forgotten })
    // An RPC in trouble is asked less and less often.
    await wait(Math.min(everyMs * 2 ** failures, Math.max(everyMs, LONGEST_WAIT_MS)), signal)
  }
}

// ── What was seen, on this device ──────────────────────────────────────────

const VERSION = 1
/** The most deposits kept for one wallet: anybody can send a crumb, and storage is small. */
export const MOST_KEPT = 5_000

export interface DepositsSeen {
  deposits: MuxedDeposit[]
  /** The first ledger that was looked in, and where to go on from. Null before the first read. */
  from: number | null
  readTo: string | null
  /** The last stretch of ledgers that nobody looked in before the network forgot it, until dismissForgotten. */
  forgotten: { from: number; to: number } | null
}

const NOTHING: DepositsSeen = { deposits: [], from: null, readTo: null, forgotten: null }

function seenIn(text: string | null): DepositsSeen | null {
  try {
    const raw = JSON.parse(text ?? '') as Record<string, unknown>
    if (raw.version !== VERSION || !Array.isArray(raw.deposits)) return null
    const deposits = raw.deposits.flatMap((one: Record<string, unknown> | null): MuxedDeposit[] => {
      const { eventId, txHash, ledger, at, from, asset, amount, id } = one ?? {}
      const text = [eventId, txHash, at, from, amount, id].every((part) => typeof part === 'string')
      if (!text || !/^[1-9]\d*$/.test(String(amount)) || !Number.isInteger(ledger)) return []
      if (!(DEPOSIT_ASSETS as readonly unknown[]).includes(asset)) return []
      return [{ ...(one as unknown as MuxedDeposit), amount: BigInt(String(amount)) }]
    })
    const readTo = typeof raw.readTo === 'string' && ledgerOf(raw.readTo) !== null ? raw.readTo : null
    const gap = raw.forgotten as DepositsSeen['forgotten']
    return {
      deposits: together(deposits, []),
      // Without a place to go on from, all of it is read again.
      from: readTo !== null && Number.isInteger(raw.from) ? Number(raw.from) : null,
      readTo: Number.isInteger(raw.from) ? readTo : null,
      forgotten: Number.isInteger(gap?.from) && Number.isInteger(gap?.to) ? { from: gap!.from, to: gap!.to } : null,
    }
  } catch {
    return null
  }
}

/** What this device has seen come in to `wallet`'s addresses on this network. Never throws, and asks no network. */
export const depositsSeen = (wallet: string): DepositsSeen => seenIn(readKept('seen', wallet)) ?? NOTHING

function keepSeen(wallet: string, seen: DepositsSeen): boolean {
  const before = readKept('seen', wallet)
  if (before !== null && seenIn(before) === null) putAside('seen', wallet)
  const deposits = seen.deposits.map((deposit) => ({ ...deposit, amount: deposit.amount.toString() }))
  return keep('seen', wallet, JSON.stringify({ version: VERSION, ...seen, deposits }))
}

/** Once the owner has read that some payments could not be matched, it need not be said again. */
export function dismissForgotten(wallet: string): void {
  keepSeen(wallet, { ...depositsSeen(wallet), forgotten: null })
}

export interface DepositsUpdated extends DepositsSeen {
  /** As in DepositsRead: with 'failed', what is here is what was seen before. */
  end: DepositsRead['end']
  /** False when the browser did not let what was seen be written down. */
  kept: boolean
}

/**
 * Reads what came in since this device last looked, and keeps it. Goes back to
 * the ledger the oldest address was made in when that was not read yet, as for a
 * list that was read back from a file.
 */
export async function updateDeposits(wallet: string, list: readonly DepositAddress[], signal?: AbortSignal): Promise<DepositsUpdated> {
  const before = depositsSeen(wallet)
  if (list.length === 0) return { ...before, end: 'all', kept: true }
  const ledgers = list.map((entry) => entry.fromLedger)
  // An address whose ledger is not known could be as old as the RPC's oldest.
  const oldest = ledgers.includes(null) ? 0 : Math.min(...(ledgers as number[]))
  const goOn = before.readTo !== null && before.from !== null && before.from <= oldest
  const read = await readDeposits({
    network: getNetworkName(),
    contract: wallet,
    ...(goOn ? { after: before.readTo } : { firstLedger: oldest || null }),
    signal,
  })
  // Read again here: another tab may have written while this one was asking.
  const now = depositsSeen(wallet)
  const deposits = together(now.deposits, read.deposits)
  const room = deposits.length <= MOST_KEPT
  const whole = read.readTo !== null && room
  const next: DepositsSeen = {
    deposits: room ? deposits : together(now.deposits, []),
    from: whole ? (goOn ? before.from : oldest) : now.from,
    readTo: whole ? read.readTo : now.readTo,
    forgotten: read.forgotten ?? now.forgotten,
  }
  const kept = keepSeen(wallet, next) && room
  return { ...next, deposits, end: read.end, kept }
}

// ── Which address each one paid ────────────────────────────────────────────

/** 'waiting': nothing came in yet. 'part': less than was asked. 'over': more than was asked. */
export type PaidState = 'waiting' | 'part' | 'paid' | 'over'

export interface CameIn {
  state: PaidState
  /** The deposits that count: in the asset that was asked for, or in any when none was. Oldest first. */
  deposits: MuxedDeposit[]
  /** How much of each asset those are, in smallest units. */
  totals: Partial<Record<DepositAsset, bigint>>
  /** Deposits in another asset than the one asked for. They are in the wallet, and do not count here. */
  others: MuxedDeposit[]
}

/** What came in for one address, given its number and what it asks for. */
export function cameInFor(address: AskedFor & { id: string }, deposits: readonly MuxedDeposit[]): CameIn {
  const mine = together([], deposits.filter((deposit) => deposit.id === address.id))
  const counts = (deposit: MuxedDeposit) => address.asset === null || deposit.asset === address.asset
  const counted = mine.filter(counts)
  const totals: CameIn['totals'] = {}
  for (const { asset, amount } of counted) totals[asset] = (totals[asset] ?? 0n) + amount

  let state: PaidState = counted.length > 0 ? 'paid' : 'waiting'
  if (state === 'paid' && address.amount !== null && address.asset !== null) {
    const total = totals[address.asset] ?? 0n
    state = total < address.amount ? 'part' : total > address.amount ? 'over' : 'paid'
  }
  return { state, deposits: counted, totals, others: mine.filter((deposit) => !counts(deposit)) }
}

export interface SortedDeposits {
  /** The list in its own order, each address with what came in for it. */
  addresses: { address: DepositAddress; cameIn: CameIn }[]
  /** Deposits to a number that is not on the list: one taken off it, one made on another device, or somebody's own idea. */
  unknown: MuxedDeposit[]
}

/** Sorts what came in to the addresses of the list. */
export function sortDeposits(list: readonly DepositAddress[], deposits: readonly MuxedDeposit[]): SortedDeposits {
  const ids = new Set(list.map((entry) => entry.id))
  return {
    addresses: list.map((address) => ({ address, cameIn: cameInFor(address, deposits) })),
    unknown: together([], deposits.filter((deposit) => !ids.has(deposit.id))),
  }
}
