import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { ACCOUNT_UNREAD_MESSAGE } from '../../../lib/horizonError'
import { PasskeyCeremonyError, toPasskeyCeremonyError } from '../../../lib/passkeyOutcome'
import { MEMO_CHECK_FAILED_MESSAGE, NEEDS_MEMO_MESSAGE, NOT_TAKEN_MESSAGE } from '../../../lib/submitClassic'
import { LastSwapError } from '../../../lib/unconfirmed'
import { NOT_OPEN, refusalOf } from '../refusals'

const said = (err: unknown) => refusalOf(err, 'XLM', 'USDC')
/** What lib/submitClassic.ts throws for a no of Stellar. */
const refusedFor = (transaction: string, ...operations: string[]) =>
  Object.assign(new Error('in the words for sending'), { response: { status: 400, data: { extras: { result_codes: { transaction, ...(operations.length && { operations }) } } } } })
const inBrowser = (name: string, message = 'An unknown error occurred while talking to the credential manager.') => toPasskeyCeremonyError(new DOMException(message, name))

const CASES: [string, unknown, string][] = [
  ['too few offers', refusedFor('tx_failed', 'op_too_few_offers'), 'Too few people trade these two coins just now, so nothing was swapped. Try a smaller amount.'],
  ['a price that dropped', refusedFor('tx_failed', 'op_under_dest_min'), 'The price dropped further than you allowed, so nothing went through.'],
  ['too little XLM', refusedFor('tx_insufficient_balance'), 'Nothing was swapped: you have too little XLM. Stellar keeps 1 XLM aside for your account and 0.5 for each other coin you hold.'],
  ['no XLM left for a new coin', refusedFor('tx_failed', 'op_low_reserve', 'op_success'), 'Nothing was swapped. To hold a new coin you need up to 0.5 XLM more than you can spend now.'],
  ['a full account', refusedFor('tx_failed', 'op_line_full'), 'Nothing was swapped: your account cannot hold more USDC.'],
  ['a coin that is not held', refusedFor('tx_failed', 'op_no_trust'), 'Nothing was swapped: your account does not hold USDC yet.'],
  ['less than was to be paid', refusedFor('tx_failed', 'op_underfunded'), 'Nothing was swapped: you have less XLM than that.'],
  ['one that came too late', refusedFor('tx_too_late'), 'It came too late, so nothing was swapped. If it happens again, check that this device’s date and time are right.'],
  ['a key that does not fit', refusedFor('tx_bad_auth'), 'Nothing was swapped: the key in this browser does not fit your account.'],
  ['a memo', new Error(NEEDS_MEMO_MESSAGE), 'Nothing was swapped. Your account asks for a memo with every payment, and a swap has none.'],
  ['a check of the address that got no answer', new Error(MEMO_CHECK_FAILED_MESSAGE), 'Nothing was sent. Stellar did not answer just now.'],
  ['another one at the same moment', refusedFor('tx_bad_seq'), 'Nothing was swapped: something else was sent from your account at the same moment.'],
  ['a fee that is too low just now', refusedFor('tx_insufficient_fee'), 'Nothing was swapped. Stellar is busy just now, and the network fee was too low.'],
  ['an offer of one’s own', refusedFor('tx_failed', 'op_cross_self'), 'Nothing was swapped: it would have traded with an open offer of your own.'],
  ['a code that says little', refusedFor('tx_failed', 'op_malformed'), 'Stellar refused it, so nothing was swapped. Another amount or another coin may go through.'],
  ['a code that nobody knows', refusedFor('tx_not_supported'), 'Stellar refused it, so nothing was swapped. Another amount or another coin may go through.'],
  ['a no without a code', new Error(NOT_TAKEN_MESSAGE), 'Nothing was sent. Stellar did not answer just now.'],
  ['an account that could not be read', new Error(ACCOUNT_UNREAD_MESSAGE), 'Nothing was sent. Veil could not read your account just now. Check your connection.'],
  ['no answer', new Error('Request failed with status code 502'), 'Nothing was sent. Stellar did not answer just now.'],
  ['a device without the passkey', inBrowser('InvalidStateError'), 'Nothing was sent. This device has no passkey for this wallet. Use a device that has it, or add one in Settings, under Passkeys.'],
  ['a browser without the id of a passkey', new PasskeyCeremonyError('refused', 'No passkey found. Register the wallet first, then try again.'), 'Nothing was sent. This device has no passkey for this wallet. Use a device that has it, or add one in Settings, under Passkeys.'],
  ['a browser that has none', inBrowser('NotSupportedError'), 'Nothing was sent. This browser cannot use passkeys. Open Veil in one that can.'],
  ['a page at another address', inBrowser('SecurityError'), 'Nothing was sent. Your passkey does not work at this web address. Open Veil at the one where you made your wallet.'],
  ['a passkey that did not answer', inBrowser('UnknownError'), 'Nothing was sent, because the passkey did not answer.'],
  ['a wallet from 12 words', new PasskeyCeremonyError('refused', 'This wallet was recovered from its 12 words and has no passkey here, so it cannot do this yet. Nothing was sent.'), 'This wallet was recovered from its 12 words and has no passkey here, so it cannot do this yet. Nothing was sent.'],
  ['a sentence of Veil’s own', new Error('Soroswap could not build this swap, so nothing was sent. Try again.'), 'Soroswap could not build this swap, so nothing was sent.'],
]

describe('why a swap was not made', () => {
  it.each(CASES)('is said for somebody who does not know Stellar: %s', (_, err, words) => {
    expect(said(err)).toEqual({ title: 'The swap failed', words, go: 'again' })
  })

  it('never says "try again" twice: the button under it does', () => {
    for (const [, err] of CASES) expect(said(err).words).not.toMatch(/try again/i)
  })

  it('keeps the network’s own terms off the screen', () => {
    for (const [, err] of CASES) expect(said(err).words).not.toMatch(/token|asset|trustline|reserve|liquidity|destination|slippage|[→—!]/i)
  })

  it.each([true, false])('is no failure when it is about the last one (it went through: %s)', (wentThrough) => {
    expect(said(new LastSwapError('Your last swap went through.', wentThrough))).toEqual({ title: 'Nothing was swapped now', words: 'Your last swap went through.', go: 'back' })
  })

  it('leads to Home when the account is not open here', () => {
    expect(NOT_OPEN).toEqual({ title: 'The swap failed', words: 'Your spending account is not open in this browser, so nothing was sent. Open it at Home, then swap again.', go: 'home' })
  })
})
