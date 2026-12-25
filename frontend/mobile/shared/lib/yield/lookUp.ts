// Copied from frontend/wallet/lib/yield/lookUp.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * Where an unfinished move stands (lib/yield/unfinished.ts), as the network
 * says now: whether the transaction it did not confirm went through. What it
 * says is kept, so the screen offers only what is left to do.
 */
import { getNetworkName } from '../network'
import { sentOutcome, type SentOutcome } from './move'
import { depositLimits } from './open'
import { firstAmount, returnedBy } from './units'
import { halfMoveOf, stepHalfMove, type HalfMove } from './unfinished'

export interface LookedUp {
  /** Which of the move's two transactions was asked about. */
  which: 'first' | 'second'
  outcome: SentOutcome
  /** The move as it was, for the words. */
  was: HalfMove
}

/**
 * What came out in a first transaction that went through: a vault says it in
 * its answer; a pool paid what it was asked for. Never more than one deposit
 * may be, as in lib/yield/move.ts.
 */
async function cameOut(move: HalfMove): Promise<bigint | null> {
  const amount = move.amount ?? firstAmount(await returnedBy(move.withdrawHash))
  const limits = depositLimits()
  return amount !== null && limits && amount > limits.most ? limits.most : amount
}

/** Asks about the move kept for `account`. Null when there is none, or nothing of it to ask about. */
export async function lookUpMove(account: string): Promise<LookedUp | null> {
  const network = getNetworkName()
  const was = halfMoveOf(account, network)
  if (was?.first) {
    const outcome = await sentOutcome({ hash: was.withdrawHash, validUntil: was.first.validUntil })
    if (outcome === 'went-through') {
      stepHalfMove(account, was, { ...was, first: null, amount: await cameOut(was), error: 'The second transaction was not sent.' }, network)
    }
    if (outcome === 'did-not') stepHalfMove(account, was, null, network)
    return { which: 'first', outcome, was }
  }
  if (was?.sent) {
    const outcome = await sentOutcome(was.sent)
    if (outcome === 'went-through') stepHalfMove(account, was, null, network)
    if (outcome === 'did-not') stepHalfMove(account, was, { ...was, error: 'The second transaction did not go through.', sent: null }, network)
    return { which: 'second', outcome, was }
  }
  return null
}
