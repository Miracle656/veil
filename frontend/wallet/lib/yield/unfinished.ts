/**
 * A move on the yield screen (`/yield`) that stopped halfway. Its first
 * transaction took the money out of one place into the spending account; its
 * second did not put it into the other (lib/yield/move.ts, `deposit-failed`),
 * or was sent without the network confirming it, so it may have.
 *
 * Kept on this device for that spending account, so leaving the screen or
 * reloading it does not lose it. The screen offers to finish it until it is
 * finished, or until the person chooses to leave the money where it is. While
 * a second transaction may have gone in, it offers to check that first.
 */
import { getNetworkName } from '../network'
import type { SentTx, YieldPlace } from './move'
import { listedPlace } from './places'

export interface HalfMove {
  /** Where the money came out of, by name. */
  fromName: string
  /** Where it was going. */
  to: YieldPlace
  toName: string
  /** What arrived in the spending account, in smallest units; null when that could not be read. */
  amount: bigint | null
  /** The first transaction, which took it out. */
  withdrawHash: string
  /** Why the second did not go through, in the words it came with. */
  error: string
  /**
   * A second transaction sent without the network confirming it: it may have
   * put the money in. Null when none is waiting to be checked.
   */
  sent: SentTx | null
}

const keyOf = (account: string) => `veil_yield_move:${getNetworkName()}:${account}`

const isKind = (value: unknown): value is YieldPlace['kind'] => value === 'pool' || value === 'vault'

/** A kept second transaction, or null when there is none or it is not one. Moves kept before it existed have none. */
function sentOf(value: unknown): SentTx | null {
  if (!value || typeof value !== 'object') return null
  const { hash, validUntil } = value as Record<string, unknown>
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return null
  return { hash, validUntil: typeof validUntil === 'number' && Number.isFinite(validUntil) ? validUntil : null }
}

/** The half-done move kept for `account`, or null when there is none or it cannot be read. */
export function halfMoveOf(account: string): HalfMove | null {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(keyOf(account)) ?? 'null')
    if (!saved || typeof saved !== 'object') return null
    const { fromName, to, toName, amount, withdrawHash, error, sent } = saved as Record<string, unknown>
    if (typeof fromName !== 'string' || typeof toName !== 'string') return null
    if (typeof withdrawHash !== 'string' || typeof error !== 'string') return null
    if (amount !== null && (typeof amount !== 'string' || !/^\d+$/.test(amount))) return null
    if (!to || typeof to !== 'object') return null
    const { kind, id, asset } = to as Record<string, unknown>
    if (!isKind(kind) || typeof id !== 'string' || typeof asset !== 'string') return null
    // Only a place this network lists for deposits can be offered again. The money is in the spending account either way.
    const listed = listedPlace({ kind, id, asset }, getNetworkName())
    if (!listed || listed.takeOutOnly) return null
    return {
      fromName,
      to: { kind, id, asset },
      toName,
      amount: typeof amount === 'string' ? BigInt(amount) : null,
      withdrawHash,
      error,
      sent: sentOf(sent),
    }
  } catch {
    return null
  }
}

/** Keeps a move that stopped halfway, in place of any kept before. */
export function keepHalfMove(account: string, move: HalfMove): void {
  try {
    // Field by field: the place it was going may be a whole venue, whose figures JSON cannot hold.
    const { fromName, to, toName, amount, withdrawHash, error, sent } = move
    localStorage.setItem(
      keyOf(account),
      JSON.stringify({
        fromName,
        to: { kind: to.kind, id: to.id, asset: to.asset },
        toName,
        amount: amount === null ? null : amount.toString(),
        withdrawHash,
        error,
        sent: sent ? { hash: sent.hash, validUntil: sent.validUntil } : null,
      }),
    )
  } catch {
    // Blocked storage: the screen still shows it until it is left.
  }
}

/** Forgets it: the move was finished, or the money is to stay in the spending account. */
export function forgetHalfMove(account: string): void {
  try {
    localStorage.removeItem(keyOf(account))
  } catch {
    // Blocked storage keeps nothing to forget.
  }
}
