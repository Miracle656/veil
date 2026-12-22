import type { FeeBumpTransaction, Transaction } from '@stellar/stellar-sdk'
import { UNCONFIRMED_MESSAGE, UnconfirmedTransactionError } from './txUnconfirmed'

/** The part of a Horizon server this needs. */
interface Submits {
  submitTransaction(tx: Transaction | FeeBumpTransaction): Promise<{ hash: string }>
}

/**
 * Sends a signed classic transaction through Horizon and gives its hash.
 *
 * Horizon answers 4xx when it did not take it: that error is thrown as it
 * came, for lib/horizonError.ts to put in words. With any other failure (no
 * answer, a timeout, 5xx) it may have gone through, so an
 * UnconfirmedTransactionError is thrown, with the hash to look it up by.
 */
export async function submitClassic(server: Submits, tx: Transaction): Promise<string> {
  try {
    return (await server.submitTransaction(tx)).hash
  } catch (err) {
    const status = (err as { response?: { status?: unknown } } | null | undefined)?.response?.status
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) throw err
    const maxTime = Number(tx.timeBounds?.maxTime)
    throw new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, tx.hash().toString('hex'), maxTime > 0 ? maxTime : null)
  }
}
