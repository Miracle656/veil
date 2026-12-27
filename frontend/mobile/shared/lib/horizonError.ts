// Copied from frontend/wallet/lib/horizonError.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
/**
 * Plain English for a rejected Stellar transaction, on the web.
 *
 * A tester sent money from the web wallet on 2026-10-15 and was told
 * "Transaction failed — Request failed with status code 400". That sentence is
 * axios describing an HTTP response, and it is the only thing the screen had to
 * offer, because the send page ran every failure through `passkeyErrorMessage`
 * and that function's last resort is the raw `Error.message`.
 *
 * Horizon returns 400 for *every* rejected transaction. The status says nothing;
 * the reason is in `extras.result_codes`, which was being discarded. So a
 * destination that does not exist, an account below its reserve, a missing
 * trustline and a stale sequence number all reached the user as the same
 * sentence — and none of them as something they could act on.
 *
 * This is a deliberate copy of `frontend/mobile/lib/horizonError.ts` rather than
 * a shared module, for the reason the fee client gives: the two clients unwrap
 * different error shapes, and the wording is a product decision that should not
 * change on one platform because someone edited the other. What differs here is
 * the unwrapping — the mobile helper is handed the failure document, while on
 * web the stellar-sdk wraps it in an axios error and buries it at
 * `response.data`.
 */
import { LOOK_LIMIT_MS, refusalCode, withTimeLimit } from './txUnconfirmed'

/**
 * Said when the account that pays does not exist on the network, which is what
 * a wallet that has never received money looks like. Horizon answers 404 and
 * the SDK's message for that is the two words "Not Found".
 */
export const EMPTY_WALLET_MESSAGE =
  'This wallet has no money in it yet. Add money first, then try again.'

/** The same on testnet, where Veil fills the wallet: components/defi/EmptyTestWallet.tsx has the button. */
export const EMPTY_TEST_WALLET_MESSAGE =
  'Your test wallet is empty, so nothing was sent. Fill it with test money first, then try again.'

/** The same, where it is not known whose account it is. */
export const NO_ACCOUNT_YET_MESSAGE =
  'This account is not on Stellar yet, because no money has reached it. Add some XLM to it first, then try again.'

/**
 * Said when it is not known whether the account exists. A person with money in
 * it must not read that no money has reached it because their connection dropped.
 */
export const ACCOUNT_UNREAD_MESSAGE =
  'Your account could not be read on Stellar just now. Check your connection and try again. If no money has reached this account yet, add some XLM to it first.'

/**
 * A sentence for the bare words the SDK has when it cannot load an account, or
 * null for any other. "Not Found" is Horizon's 404. "Account not found: G…" is
 * what the SDK's Soroban client throws for every failure to read one, a dropped
 * connection as well.
 */
export function noAccountMessage(raw: string, whenEmpty = NO_ACCOUNT_YET_MESSAGE): string | null {
  if (raw === 'Not Found') return whenEmpty
  return raw.startsWith('Account not found: ') ? ACCOUNT_UNREAD_MESSAGE : null
}

/** True when Horizon said the thing asked for does not exist (HTTP 404). */
export function isHorizonNotFound(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: unknown; response?: { status?: unknown } }
  return e.response?.status === 404 || e.name === 'NotFoundError'
}

/** True when Horizon, or a node, says it is asked too often. Asking again at once would only be one question more. */
export function isHorizonBusy(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { message?: unknown; response?: { status?: unknown } }
  return e.response?.status === 429 || e.message === 'Too Many Requests'
}

/** Load the paying account, turning "it does not exist" into a sentence a person can act on. */
export async function loadPayingAccount<T>(load: () => Promise<T>, whenEmpty = EMPTY_WALLET_MESSAGE): Promise<T> {
  try {
    return await withTimeLimit(load(), LOOK_LIMIT_MS)
  } catch (err) {
    if (isHorizonNotFound(err)) throw new Error(whenEmpty)
    const said = err instanceof Error ? noAccountMessage(err.message, whenEmpty) : null
    if (said) throw new Error(said)
    throw bareWords(err) ? new Error(ACCOUNT_UNREAD_MESSAGE) : err
  }
}

/** Said when Stellar gave no answer, or one without a reason. */
export const NO_ANSWER_MESSAGE = 'Stellar did not answer just now. Try again in a moment.'

/** The words that come with a status of the web. The SDK's Horizon errors have nothing else. */
const WEB_PHRASES = /^(?:too many requests|internal server error|bad gateway|service unavailable|gateway time-?out)$/i

/**
 * True when an error has only the words of the code that asked, such as
 * "Request failed with status code 400" or "Bad Gateway", or none at all: over
 * HTTP/2 an answer has no words. They tell a person nothing.
 */
export function bareWords(err: unknown): boolean {
  const message = (err as { message?: unknown } | null | undefined)?.message
  if (typeof message !== 'string') return false
  const words = message.trim()
  return /status code \d{3}|^network ?error|^timeout of \d+|^no answer in time|^failed to fetch|^load failed/i.test(words)
    || WEB_PHRASES.test(words)
    || (words === '' && 'response' in (err as object))
}

/** Horizon's failure document, as much of it as matters here. */
type HorizonFailure = {
  extras?: {
    result_codes?: {
      transaction?: string
      operations?: string[]
    }
  }
}

/**
 * Transaction-level codes.
 *
 * `tx_insufficient_balance` is the one worth spelling out: it does not mean the
 * account is empty, it means the balance would fall below the reserve the
 * network locks — 1 XLM for the account plus 0.5 for every trustline, offer and
 * data entry it holds. An account showing 0.6 XLM with a trustline already open
 * has nothing spendable at all.
 */
const TRANSACTION_CODES: Record<string, string> = {
  tx_insufficient_balance:
    "This account doesn't have enough XLM to spare. Stellar keeps 1 XLM per account aside, and 0.5 more for each coin it can hold.",
  tx_insufficient_fee: 'The network fee offered was too low. Try again in a moment.',
  tx_bad_seq: 'Something else was sent from this account at the same moment. Try again.',
  tx_bad_auth: 'This transaction was not signed by a key the account accepts.',
  tx_bad_auth_extra: 'This transaction carried a signature the account does not need.',
  tx_no_source_account: 'The account paying for this transaction does not exist on this network yet.',
  tx_too_late:
    'This transaction expired before it reached the network. Nothing was sent. Try again; if it keeps happening, check that your phone’s date and time are set automatically.',
  tx_too_early: 'This transaction was submitted before its valid-from time.',
  tx_failed: 'One of the operations in this transaction failed.',
}

/** Operation-level codes, which say more than `tx_failed` on its own. */
const OPERATION_CODES: Record<string, string> = {
  op_underfunded: "There isn't enough of that asset in the account to send.",
  op_low_reserve:
    "This account doesn't have enough XLM to spare. Stellar keeps 0.5 XLM aside for each coin it can hold.",
  op_no_trust: 'The destination has not opted in to this asset yet.',
  op_no_destination: 'The destination account does not exist on this network.',
  op_line_full: 'The destination cannot hold any more of this asset.',
  op_no_issuer: 'The issuer of this asset does not exist.',
  op_cannot_delete: 'A pool you are in still uses this asset. Take everything out of that pool first, then try again.',
  op_under_dest_min: 'The price dropped further than you allowed, so nothing went through. Try again.',
  op_over_source_max: 'The price rose further than you allowed, so nothing went through. Try again.',
  op_too_few_offers: 'There is not enough liquidity for this trade right now.',
  op_cross_self: 'This trade would have matched against your own offer.',
  op_malformed: 'This operation was rejected as malformed.',
}

/**
 * Dig the failure document out of whatever the caller caught.
 *
 * Three shapes reach here and all three are real: the document itself, an axios
 * error carrying it at `response.data`, and the stellar-sdk's own `NetworkError`
 * which keeps it in the same place but is not an axios error. Checking one shape
 * is how a translator silently stops translating.
 */
function failureDocument(value: unknown): HorizonFailure | null {
  if (!value || typeof value !== 'object') return null

  const direct = value as HorizonFailure
  if (direct.extras?.result_codes) return direct

  const nested = (value as { response?: { data?: unknown } }).response?.data
  if (nested && typeof nested === 'object' && (nested as HorizonFailure).extras?.result_codes) {
    return nested as HorizonFailure
  }

  return null
}

/** The codes of a refusal: those of the steps that failed, which say more, and then the transaction's. None when it is not one. */
export function refusalCodes(value: unknown): string[] {
  const { transaction, operations = [] } = failureDocument(value)?.extras?.result_codes ?? {}
  return [...operations.filter((code) => code && code !== 'op_success'), ...(transaction ? [transaction] : [])]
}

export const REJECTED = 'The network rejected this transaction.'

/** For a code nobody has put in words: it goes to the console, and never on a screen. */
function unnamed(code: string): string {
  console.error('[stellar] transaction rejected:', code)
  return `${REJECTED} Nothing moved. Try again in a moment.`
}

/**
 * A readable message for a Horizon failure, or null when the value is not one.
 *
 * Returning null rather than a fallback sentence is what lets a caller chain
 * this ahead of its existing handling: a cancelled passkey is not a Horizon
 * failure and must not be described as one.
 *
 * Operation codes are preferred over the transaction code: `tx_failed` only
 * says that something in the transaction failed, while the operation code says
 * which thing and why.
 */
export function horizonErrorMessage(value: unknown): string | null {
  const codes = failureDocument(value)?.extras?.result_codes
  if (!codes) return null

  const failedOps = (codes.operations ?? []).filter((c) => c && c !== 'op_success')
  for (const code of failedOps) {
    const known = OPERATION_CODES[code]
    if (known) return known
  }

  const tx = codes.transaction
  if (tx && tx !== 'tx_failed') {
    return TRANSACTION_CODES[tx] ?? unnamed(tx)
  }

  // `tx_failed` with only unrecognised operation codes: say no more than is
  // known, and leave the codes in the console for whoever looks into it.
  if (failedOps.length > 0) {
    return unnamed(failedOps.join(', '))
  }

  return tx ? (TRANSACTION_CODES[tx] ?? unnamed(tx)) : null
}

/**
 * The same, for a transaction a Soroban node refused when it was sent. The
 * node gives the code as `txBadAuth`, inside `errorResult`.
 */
export function refusedMessage(sent: { errorResult?: unknown }): string {
  const code = refusalCode(sent)?.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
  const said = (code && TRANSACTION_CODES[code]) || (code ? unnamed(code) : REJECTED)
  return said.includes('Nothing was sent') ? said : `Nothing was sent. ${said}`
}

/** What a screen shows of any failure with Stellar: its reason in words, or `silent` when there is none. */
export function errorInWords(err: unknown, silent = NO_ANSWER_MESSAGE): string {
  return horizonErrorMessage(err) ?? (bareWords(err) ? silent : err instanceof Error ? err.message : String(err))
}
