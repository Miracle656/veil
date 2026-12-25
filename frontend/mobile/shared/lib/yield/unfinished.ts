// Copied from frontend/wallet/lib/yield/unfinished.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { localStorage } from '../onPhone'
/**
 * A move on the yield screen (`/yield`) that is not finished: one under way,
 * or one that stopped (lib/yield/move.ts). It is kept on this device, for that
 * spending account, from just before its first transaction is sent until both
 * have gone through or the person leaves it, so closing the page at any moment
 * loses nothing. It is in one of three steps:
 *
 * - `first` is set: the first transaction, out of a place, was sent, and the
 *   network has not said whether it went through. The money is in that place or
 *   in the spending account.
 * - neither `first` nor `sent`: the money is in the spending account, and the
 *   second transaction is still to make.
 * - `sent` is set: the second was sent, and the network has not said whether it
 *   went through.
 *
 * There is one at a time. While there is one, lib/yield/move.ts starts no other
 * move and puts nothing else into the place it was going, and the network is
 * asked about a transaction it did not confirm (lib/yield/lookUp.ts) before
 * anything more is offered.
 */
import { getNetworkName, type VeilNetworkName } from '../network'
import type { SentTx, YieldPlace } from './move'
import { listedPlace } from './places'

export interface HalfMove {
  /** Where the money came out of, by name. */
  fromName: string
  /** Where it was going. */
  to: YieldPlace
  toName: string
  /**
   * What arrived in the spending account, in smallest units, or while `first`
   * is set what it asked for; null when that could not be read.
   */
  amount: bigint | null
  /** The first transaction, which takes it out. */
  withdrawHash: string
  /** Set while the network has not said whether the first went through. */
  first: { validUntil: number | null } | null
  /** Why the second did not go through, in the words it came with; empty when it was not tried. */
  error: string
  /**
   * A second transaction sent without the network confirming it: it may have
   * put the money in. Null when none is waiting to be checked.
   */
  sent: SentTx | null
}

/** Whether it waits for the person to choose how much to put in, since what arrived could not be read. */
export const choosesAmount = (move: HalfMove): boolean => move.amount === null && move.first === null && move.sent === null

const keyOf = (account: string, network: VeilNetworkName) => `veil_yield_move:${network}:${account}`

const isKind = (value: unknown): value is YieldPlace['kind'] => value === 'pool' || value === 'vault'

const validUntilOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** A kept second transaction, or null when there is none or it is not one. Moves kept before it existed have none. */
function sentOf(value: unknown): SentTx | null {
  if (!value || typeof value !== 'object') return null
  const { hash, validUntil } = value as Record<string, unknown>
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null
  return { hash, validUntil: validUntilOf(validUntil) }
}

/** The unfinished move kept for `account`, or null when there is none or it cannot be read. */
export function halfMoveOf(account: string, network: VeilNetworkName = getNetworkName()): HalfMove | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(keyOf(account, network)) ?? 'null')
    if (!saved || typeof saved !== 'object') return null
    const { fromName, to, toName, amount, withdrawHash, first, error, sent } = saved as Record<string, unknown>
    if (typeof fromName !== 'string' || typeof toName !== 'string') return null
    if (typeof withdrawHash !== 'string' || typeof error !== 'string') return null
    if (amount !== null && (typeof amount !== 'string' || !/^\d+$/.test(amount))) return null
    if (!to || typeof to !== 'object') return null
    const { kind, id, asset } = to as Record<string, unknown>
    if (!isKind(kind) || typeof id !== 'string' || typeof asset !== 'string') return null
    // Only a place this network lists for deposits can be offered again. The money is in the spending account either way.
    const listed = listedPlace({ kind, id, asset }, network)
    if (!listed || listed.takeOutOnly) return null
    return {
      fromName,
      to: { kind, id, asset },
      toName,
      amount: typeof amount === 'string' ? BigInt(amount) : null,
      withdrawHash,
      first: first && typeof first === 'object' ? { validUntil: validUntilOf((first as Record<string, unknown>).validUntil) } : null,
      error,
      sent: sentOf(sent),
    }
  } catch {
    return null
  }
}

/** Keeps a move, in place of any kept before. False when this browser keeps nothing. */
export function keepHalfMove(account: string, move: HalfMove, network: VeilNetworkName = getNetworkName()): boolean {
  try {
    // Field by field: the place it was going may be a whole venue, whose figures JSON cannot hold.
    const { fromName, to, toName, amount, withdrawHash, first, error, sent } = move
    const text = JSON.stringify({
      fromName,
      to: { kind: to.kind, id: to.id, asset: to.asset },
      toName,
      amount: amount === null ? null : amount.toString(),
      withdrawHash,
      first: first ? { validUntil: first.validUntil } : null,
      error,
      sent: sent ? { hash: sent.hash, validUntil: sent.validUntil } : null,
    })
    localStorage.setItem(keyOf(account, network), text)
    return localStorage.getItem(keyOf(account, network)) === text
  } catch {
    return false
  }
}

/** Forgets it: the move was finished, or the money is to stay where it is. */
export function forgetHalfMove(account: string, network: VeilNetworkName = getNetworkName()): void {
  try {
    localStorage.removeItem(keyOf(account, network))
  } catch {
    // Blocked storage keeps nothing to forget.
  }
}

/** Whether two moves are the same one, at the same step. */
export const sameStep = (a: HalfMove, b: HalfMove): boolean =>
  a.withdrawHash === b.withdrawHash && (a.first === null) === (b.first === null) && (a.sent?.hash ?? null) === (b.sent?.hash ?? null)

/**
 * Takes a kept move from `was` to `now`, or forgets it when `now` is null.
 * Changes nothing, and gives false, when what is kept is no longer `was`:
 * another window carried it on, or left it.
 */
export function stepHalfMove(account: string, was: HalfMove, now: HalfMove | null, network: VeilNetworkName = getNetworkName()): boolean {
  const kept = halfMoveOf(account, network)
  if (!kept || !sameStep(kept, was)) return false
  if (now) return keepHalfMove(account, now, network)
  forgetHalfMove(account, network)
  return true
}
