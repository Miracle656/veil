// Copied from frontend/wallet/lib/submitClassic.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { AccountRequiresMemoError, type FeeBumpTransaction, type Transaction } from '@stellar/stellar-sdk'
import { REJECTED, errorInWords } from './horizonError'
import { LOOK_LIMIT_MS, UNCONFIRMED_MESSAGE, UnconfirmedTransactionError, withTimeLimit } from './txUnconfirmed'

/** The part of a Horizon server this needs. */
interface Submits {
  checkMemoRequired(tx: Transaction | FeeBumpTransaction): Promise<void>
  submitTransaction(
    tx: Transaction | FeeBumpTransaction,
    opts: { skipMemoRequiredCheck: boolean },
  ): Promise<{ hash: string }>
}

export const NEEDS_MEMO_MESSAGE = 'This address needs a memo. Add it, then try again.'
export const MEMO_CHECK_FAILED_MESSAGE =
  'Stellar did not answer when Veil checked the address, so nothing was sent. Try again in a moment.'

/** Refused by Horizon without a code, such as when it is asked too often. */
export const NOT_TAKEN_MESSAGE = `${REJECTED} Nothing was sent. Try again in a moment.`

/**
 * Sends a signed classic transaction through Horizon and gives its hash.
 *
 * The SDK asks first whether an address that is paid needs a memo. That is
 * done here on its own, because nothing was sent when it fails, or when it gets
 * no answer in time: a plain Error says so. `onSending` is given the hash after
 * it, just before it is sent.
 *
 * Horizon answers 4xx when it did not take it: the error says why in words, and
 * keeps Horizon's `response` for who looks its codes up. With any other failure (no
 * answer, a timeout, 5xx) it may have gone through, so an
 * UnconfirmedTransactionError is thrown, with the hash to look it up by.
 */
export async function submitClassic(
  server: Submits,
  tx: Transaction | FeeBumpTransaction,
  onSending?: (hash: string) => void,
): Promise<string> {
  const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx
  try {
    // It looks at one address after another.
    await withTimeLimit(server.checkMemoRequired(tx), LOOK_LIMIT_MS * inner.operations.length)
  } catch (err) {
    throw new Error(err instanceof AccountRequiresMemoError ? NEEDS_MEMO_MESSAGE : MEMO_CHECK_FAILED_MESSAGE)
  }
  const hash = tx.hash().toString('hex')
  onSending?.(hash)
  try {
    return (await server.submitTransaction(tx, { skipMemoRequiredCheck: true })).hash
  } catch (err) {
    const status = (err as { response?: { status?: unknown } } | null | undefined)?.response?.status
    if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408) {
      throw Object.assign(new Error(errorInWords(err, NOT_TAKEN_MESSAGE)), { response: (err as { response: unknown }).response })
    }
    const maxTime = Number(inner.timeBounds?.maxTime)
    throw new UnconfirmedTransactionError(UNCONFIRMED_MESSAGE, hash, maxTime > 0 ? maxTime : null)
  }
}
