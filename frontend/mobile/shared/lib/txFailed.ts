// Copied from frontend/wallet/lib/txFailed.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * A transaction that is known not to have gone through, said in words.
 *
 * `message` is for the person: that it did not go through, that nothing moved,
 * and what to do. What the network answered, in codes, is in `detail`, for the
 * code that looks a contract's own error up in it, and in the console. No screen
 * shows it: "FAILED (resultXdr: AAAA…)" tells nobody anything.
 *
 * One that may have gone through is never this: see lib/txUnconfirmed.ts.
 */
import type { FeeBumpTransaction, Transaction } from '@stellar/stellar-sdk'

import { tooDearMessage } from '@veil/testnet-fees'
import { refusedMessage } from './horizonError'
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError, sequenceUsed } from './txUnconfirmed'

export class TransactionFailedError extends Error {
  constructor(
    message: string,
    readonly detail: string,
    /** The contract call stopped in a ledger, for a reason simulation had not met. */
    readonly trapped = false,
  ) {
    super(message)
    this.name = 'TransactionFailedError'
  }
}

/** Refused while it was being checked, before it was sent. */
export const NOT_SENT_MESSAGE =
  'Stellar would not take this just now. It did not go through, and nothing moved. Try again in a moment.'

/** It reached a ledger and failed there. All it did is undone, but for the network fee. */
export const FAILED_MESSAGE =
  'It did not go through. Nothing moved, and only the network fee was taken. Try again in a moment.'

/** The same, when what was set aside for storage no longer covered it (@veil/testnet-fees). */
export const STORAGE_COST_ROSE_MESSAGE =
  'It did not go through: what Stellar charges to run it rose just as it was sent. Nothing moved, and only the network fee was taken. Try again.'

/** What a node's refusal to simulate a transaction becomes. It was not signed for sending, let alone sent. */
export function notSent(simulationError: string, detail = `Simulation failed: ${simulationError}`): TransactionFailedError {
  console.error('[soroban] simulation failed:', simulationError)
  return new TransactionFailedError(NOT_SENT_MESSAGE, detail)
}

/**
 * What a node's refusal of a sent transaction becomes. One whose sequence number is used may be the one that used it.
 * With `tx`, what was sent, a testnet account that cannot pay for it is told what it needs.
 */
export function refused(sent: { hash: string; errorResult?: unknown }, tx?: Transaction | FeeBumpTransaction): Error {
  return sequenceUsed(sent)
    ? new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, sent.hash, null)
    : new Error((tx && tooDearMessage(sent, tx)) ?? refusedMessage(sent))
}

/** What a transaction found in a ledger as failed becomes. `reason` is describeFailure's (lib/walletInvoke.ts). */
export function failedOnLedger(result: unknown, reason: string): TransactionFailedError {
  return new TransactionFailedError(
    storageCostRose(result) ? STORAGE_COST_ROSE_MESSAGE : FAILED_MESSAGE,
    `Transaction failed: ${reason}`,
    callResult(result) === 'invokeHostFunctionTrapped',
  )
}

/** Whether a failed contract call ran out of the refundable part of its fee: INSUFFICIENT_REFUNDABLE_FEE. */
const storageCostRose = (result: unknown) => callResult(result) === 'invokeHostFunctionInsufficientRefundableFee'

/** What became of a failed transaction's contract call, by its name in the network's own terms. */
function callResult(result: unknown): string | null {
  try {
    type Named = { switch(): { name: string } }
    type Result = Named & {
      results(): { tr(): { invokeHostFunctionResult(): Named } }[]
      innerResultPair(): { result(): { result(): Result } }
    }
    const outer = (result as { resultXdr: { result(): Result } }).resultXdr.result()
    // One that went out in a fee bump has its own result inside it.
    const own = outer.switch().name === 'txFeeBumpInnerFailed' ? outer.innerResultPair().result().result() : outer
    return own.results()[0].tr().invokeHostFunctionResult().switch().name
  } catch {
    return null
  }
}

/** What an error says in the network's own terms, to look a contract's code up in. Never shown. */
export function technicalDetail(err: unknown): string {
  if (err instanceof TransactionFailedError) return err.detail
  if (err instanceof Error) return err.message
  const message = (err as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string' ? message : String(err ?? '')
}
