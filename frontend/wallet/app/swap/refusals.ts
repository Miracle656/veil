/**
 * What the page says of a swap that was not made: the title, the words, and the button
 * under them. What lib/horizonError.ts says of the same codes is for sending to somebody
 * else. Here both ends are the person's own account, and what was asked for is a trade.
 */
import { ACCOUNT_UNREAD_MESSAGE, bareWords, errorInWords, refusalCodes } from '@/lib/horizonError'
import { PASSKEY_SECURITY_MESSAGE, PASSKEY_UNSUPPORTED_MESSAGE, PasskeyCeremonyError } from '@/lib/passkeyOutcome'
import { MEMO_CHECK_FAILED_MESSAGE, NEEDS_MEMO_MESSAGE, NOT_TAKEN_MESSAGE } from '@/lib/submitClassic'
import { LastSwapError } from '@/lib/unconfirmed'

export interface Refusal {
  title: string
  words: string
  /** Another try at a new price, the form as it is, or Home. */
  go: 'again' | 'back' | 'home'
}

const failed = (words: string, go: Refusal['go'] = 'again'): Refusal => ({ title: 'The swap failed', words, go })

/** The key that signs is not in this browser. */
export const NOT_OPEN = failed('Your spending account is not open in this browser, so nothing was sent. Open it at Home, then swap again.', 'home')

/** What was sent did not go through, which was only known later. */
export const DID_NOT = failed('It did not go through, and nothing was swapped.')

/** By the code that Stellar refused it with. */
const REFUSED = new Map<string, (from: string, to: string) => string>([
  ['op_too_few_offers', () => 'Too few people trade these two coins just now, so nothing was swapped. Try a smaller amount.'],
  ['op_under_dest_min', () => 'The price dropped further than you allowed, so nothing went through.'],
  ['op_cross_self', () => 'Nothing was swapped: it would have traded with an open offer of your own.'],
  ['op_low_reserve', () => 'Nothing was swapped. To hold a new coin you need up to 0.5 XLM more than you can spend now.'],
  ['op_line_full', (_, to) => `Nothing was swapped: your account cannot hold more ${to}.`],
  ['op_no_trust', (_, to) => `Nothing was swapped: your account does not hold ${to} yet.`],
  ['op_underfunded', (from) => `Nothing was swapped: you have less ${from} than that.`],
  ['tx_insufficient_balance', () => 'Nothing was swapped: you have too little XLM. Stellar keeps 1 XLM aside for your account and 0.5 for each other coin you hold.'],
  ['tx_too_late', () => 'It came too late, so nothing was swapped. If it happens again, check that this device’s date and time are right.'],
  ['tx_bad_auth', () => 'Nothing was swapped: the key in this browser does not fit your account.'],
  ['tx_bad_seq', () => 'Nothing was swapped: something else was sent from your account at the same moment.'],
  ['tx_insufficient_fee', () => 'Nothing was swapped. Stellar is busy just now, and the network fee was too low.'],
])
/** For any other code, which would tell a person nothing. */
const OTHER = 'Stellar refused it, so nothing was swapped. Another amount or another coin may go through.'

const NO_ANSWER = 'Nothing was sent. Stellar did not answer just now.'

/** By the sentence that another page would show. */
const SAID = new Map([
  [NEEDS_MEMO_MESSAGE, 'Nothing was swapped. Your account asks for a memo with every payment, and a swap has none.'],
  [MEMO_CHECK_FAILED_MESSAGE, NO_ANSWER],
  [NOT_TAKEN_MESSAGE, NO_ANSWER],
  [ACCOUNT_UNREAD_MESSAGE, 'Nothing was sent. Veil could not read your account just now. Check your connection.'],
])

function ofPasskey({ outcome, message }: PasskeyCeremonyError): string {
  if (outcome === 'failed') return 'Nothing was sent, because the passkey did not answer.'
  if (message === PASSKEY_UNSUPPORTED_MESSAGE) return 'Nothing was sent. This browser cannot use passkeys. Open Veil in one that can.'
  if (message === PASSKEY_SECURITY_MESSAGE) return 'Nothing was sent. Your passkey does not work at this web address. Open Veil at the one where you made your wallet.'
  // A wallet from 12 words never had one, and is told so.
  if (message.includes('Nothing was sent')) return message
  return 'Nothing was sent. This device has no passkey for this wallet. Use a device that has it, or add one in Settings, under Passkeys.'
}

/** Why a swap from `from` to `to` was not made. */
export function refusalOf(err: unknown, from: string, to: string): Refusal {
  // The last one is still open, or went through: this one did not fail.
  if (err instanceof LastSwapError) return { title: 'Nothing was swapped now', words: err.message, go: 'back' }
  if (err instanceof PasskeyCeremonyError) return failed(ofPasskey(err))
  const codes = refusalCodes(err)
  const refused = codes.map((code) => REFUSED.get(code)).find(Boolean)
  if (codes.length > 0) return failed(refused?.(from, to) ?? OTHER)
  if (bareWords(err)) return failed(NO_ANSWER)
  const words = errorInWords(err)
  // The button under it says that already.
  return failed(SAID.get(words) ?? words.replace(/ Try again(?: in a moment)?\.$/, ''))
}
