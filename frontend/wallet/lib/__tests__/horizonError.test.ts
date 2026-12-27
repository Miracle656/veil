/**
 * What a rejected transaction says to the person who sent it.
 *
 * The case that prompted this: a tester saw "Request failed with status code
 * 400" on the web Send screen. Horizon answers 400 for every rejected
 * transaction, so the status carried no information at all — the reason was in
 * the response body the client threw away. These pin the unwrapping (the shape
 * the stellar-sdk actually throws) and the rule that a non-Horizon failure is
 * left alone, because that is what lets this run ahead of the passkey handling
 * without describing a cancelled passkey as a network rejection.
 */

import { ACCOUNT_UNREAD_MESSAGE, EMPTY_WALLET_MESSAGE, bareWords, horizonErrorMessage, isHorizonBusy, loadPayingAccount, refusalCodes } from '../horizonError'
import { LOOK_LIMIT_MS } from '../txUnconfirmed'

/** What the stellar-sdk throws out of `submitTransaction` on a 400. */
function sdkError(result_codes: { transaction?: string; operations?: string[] }) {
  const err = new Error('Request failed with status code 400') as Error & {
    response?: { data?: unknown }
  }
  err.response = {
    data: {
      type: 'https://stellar.org/horizon-errors/transaction_failed',
      title: 'Transaction Failed',
      status: 400,
      extras: { result_codes },
    },
  }
  return err
}

describe('horizonErrorMessage', () => {
  it('reads the codes out of what the SDK actually throws', () => {
    expect(horizonErrorMessage(sdkError({ transaction: 'tx_failed', operations: ['op_no_destination'] })))
      .toBe('The destination account does not exist on this network.')
  })

  it('accepts a bare failure document too', () => {
    expect(horizonErrorMessage({ extras: { result_codes: { transaction: 'tx_bad_seq' } } }))
      .toBe('Something else was sent from this account at the same moment. Try again.')
  })

  // The whole point: the status code is not the message.
  it('never answers with the HTTP status', () => {
    const message = horizonErrorMessage(sdkError({ transaction: 'tx_insufficient_balance' }))
    expect(message).not.toContain('400')
    expect(message).toContain('enough XLM')
  })

  it('says how much XLM Stellar keeps aside, in words that anybody knows', () => {
    for (const [transaction, operation, says] of [
      ['tx_insufficient_balance', undefined, /1 XLM per account.* 0\.5 more for each coin/],
      ['tx_failed', 'op_low_reserve', /0\.5 XLM aside for each coin/],
    ] as const) {
      const message = horizonErrorMessage(sdkError({ transaction, operations: operation ? [operation] : [] }))
      expect(message).toMatch(says)
      expect(message).not.toMatch(/reserve|trustline|locks/i)
    }
  })

  it('prefers the operation code over tx_failed, which says nothing', () => {
    expect(horizonErrorMessage(sdkError({ transaction: 'tx_failed', operations: ['op_underfunded'] })))
      .toBe("There isn't enough of that asset in the account to send.")
  })

  // The network's CHANGE_TRUST_CANNOT_DELETE: a pool's line still uses the asset.
  it('says that a pool still uses an asset that cannot be removed', () => {
    expect(horizonErrorMessage(sdkError({ transaction: 'tx_failed', operations: ['op_cannot_delete'] })))
      .toBe('A pool you are in still uses this asset. Take everything out of that pool first, then try again.')
  })

  it('skips the operations that succeeded', () => {
    // A send with the platform fee appended: the user's payment went through
    // and ours is the one that failed.
    expect(horizonErrorMessage(sdkError({ transaction: 'tx_failed', operations: ['op_success', 'op_no_trust'] })))
      .toBe('The destination has not opted in to this asset yet.')
  })

  it('keeps an unrecognised code off the screen, and in the console', () => {
    const said = jest.spyOn(console, 'error').mockImplementation(() => {})
    expect(horizonErrorMessage(sdkError({ transaction: 'tx_failed', operations: ['op_something_new'] })))
      .toBe('The network rejected this transaction. Nothing moved. Try again in a moment.')
    expect(horizonErrorMessage(sdkError({ transaction: 'tx_not_a_real_code' })))
      .toBe('The network rejected this transaction. Nothing moved. Try again in a moment.')
    expect(said.mock.calls.flat()).toEqual(expect.arrayContaining(['op_something_new', 'tx_not_a_real_code']))
    said.mockRestore()
  })

  // Returning null is what makes this safe to chain ahead of the existing
  // handling. A sentence here would relabel every cancelled passkey.
  it.each([
    ['a cancelled passkey', new DOMException('The operation was aborted', 'NotAllowedError')],
    ['a plain error', new Error('Network request failed')],
    ['a 404 with no codes', { response: { data: { status: 404, title: 'Resource Missing' } } }],
    ['nothing', null],
    ['a string', 'boom'],
  ])('leaves %s alone', (_label, value) => {
    expect(horizonErrorMessage(value)).toBeNull()
  })

  it('is null when the extras carry no result codes', () => {
    expect(horizonErrorMessage({ extras: { envelope_xdr: 'AAAA...' } })).toBeNull()
  })
})

describe('an answer of the web without a reason in it', () => {
  /** What the SDK throws when Horizon does not answer with 200: the words of the status, which HTTP/2 does not have. */
  const answered = (status: number, statusText: string) => Object.assign(new Error(statusText), { response: { status } })

  it.each([
    [429, 'Too Many Requests'], [500, 'Internal Server Error'], [502, 'Bad Gateway'], [503, 'Service Unavailable'], [504, 'Gateway Timeout'], [504, 'Gateway Time-out'], [429, ''],
  ])('has only bare words: %i "%s"', async (status, statusText) => {
    expect(bareWords(answered(status, statusText))).toBe(true)
    await expect(loadPayingAccount(async () => { throw answered(status, statusText) })).rejects.toThrow(ACCOUNT_UNREAD_MESSAGE)
  })

  it('is told from a sentence, from an error that has no words, and from an account that does not exist', async () => {
    expect(bareWords(new Error('This service unavailable today is back tomorrow.'))).toBe(false)
    expect(bareWords(new DOMException('', 'UnknownError'))).toBe(false)
    await expect(loadPayingAccount(async () => { throw answered(404, '') })).rejects.toThrow(EMPTY_WALLET_MESSAGE)
  })
})

describe('loadPayingAccount', () => {
  afterEach(() => jest.useRealTimers())

  // Breaks: a payment stands at its passkey for ever, because Stellar never said what the account has.
  it('waits ten seconds for the account, and then says that it could not be read', async () => {
    jest.useFakeTimers()
    const said = jest.fn()
    void loadPayingAccount(() => new Promise(() => {})).catch((err: Error) => said(err.message))
    await jest.advanceTimersByTimeAsync(LOOK_LIMIT_MS - 1)
    expect(said).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1)
    expect(said).toHaveBeenCalledWith(ACCOUNT_UNREAD_MESSAGE)
  })
})

describe('refusalCodes', () => {
  it('gives the codes of what failed first, and then the transaction’s', () => {
    expect(refusalCodes(sdkError({ transaction: 'tx_failed', operations: ['op_success', 'op_no_trust'] }))).toEqual(['op_no_trust', 'tx_failed'])
    expect(refusalCodes(sdkError({ transaction: 'tx_bad_seq' }))).toEqual(['tx_bad_seq'])
  })

  it('has none for anything else', () => {
    expect(refusalCodes(new Error('Network request failed'))).toEqual([])
  })
})

describe('isHorizonBusy', () => {
  it('knows "too many requests", as the SDK throws it for an account and as a node answers it', () => {
    // The SDK throws the answer's words and its body, which has a status of its own.
    expect(isHorizonBusy(Object.assign(new Error('Too Many Requests'), { response: { title: 'Rate Limit Exceeded', status: 429 } }))).toBe(true)
    expect(isHorizonBusy(Object.assign(new Error('Too Many Requests'), { response: 'slow down' }))).toBe(true)
    expect(isHorizonBusy(Object.assign(new Error('Request failed with status code 429'), { response: { status: 429, data: {} } }))).toBe(true)
  })

  it('takes no other answer for it', () => {
    for (const err of [null, undefined, 'Too Many', new Error('offline'), Object.assign(new Error('Not Found'), { response: { status: 404 } }), Object.assign(new Error('Service Unavailable'), { response: { status: 503 } })]) {
      expect(isHorizonBusy(err)).toBe(false)
    }
  })
})
