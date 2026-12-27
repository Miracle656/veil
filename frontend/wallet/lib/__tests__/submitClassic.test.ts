/**
 * @jest-environment node
 *
 * What Horizon’s answers say about a payment (lib/submitClassic.ts).
 */
import { Account, AccountRequiresMemoError, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'

import { MEMO_CHECK_FAILED_MESSAGE, NEEDS_MEMO_MESSAGE, NOT_TAKEN_MESSAGE, submitClassic } from '../submitClassic'
import { LOOK_LIMIT_MS, UnconfirmedTransactionError } from '../txUnconfirmed'

const payer = Keypair.random()
const tx = new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimebounds(0, 1_900_000_000)
  .build()
const answers = (err: unknown) => submitClassic({ checkMemoRequired: async () => {}, submitTransaction: async () => { throw err } }, tx).catch((e: unknown) => e)
const status = (code: number) => Object.assign(new Error(`status ${code}`), { response: { status: code } })

it('gives the hash of one that went through', async () => {
  expect(await submitClassic({ checkMemoRequired: async () => {}, submitTransaction: async () => ({ hash: 'ab' }) }, tx)).toBe('ab')
})

// Breaks: a screen shows "Request failed with status code 400", which tells nobody what is so or what to do.
it.each([
  [400, { extras: { result_codes: { transaction: 'tx_bad_seq' } } }, /^Something else was sent from this account at the same moment\. Try again\.$/],
  [429, undefined, NOT_TAKEN_MESSAGE],
])('says a refusal in words, and keeps what Horizon answered: %s', async (code, data, words) => {
  const response = { status: code, data }
  const caught = await answers(Object.assign(new Error(`Request failed with status code ${code}`), { response }))
  expect(caught).not.toBeInstanceOf(UnconfirmedTransactionError)
  expect((caught as Error).message).toEqual(typeof words === 'string' ? words : expect.stringMatching(words))
  expect(caught).toMatchObject({ response })
})

// Breaks: a payment that may have been made is called failed, and made again.
it.each([['no answer', new Error('Network Error')], ['a timeout', status(504)], ['a broken server', status(500)], ['a slow request', status(408)]])(
  'does not know after %s, and gives the hash to look it up by',
  async (_case, err) => {
    const caught = await answers(err)
    expect(caught).toBeInstanceOf(UnconfirmedTransactionError)
    expect(caught).toMatchObject({ hash: tx.hash().toString('hex'), validUntil: 1_900_000_000 })
  },
)

// Breaks: a payment that was never sent is said to have been sent, and the person is not told that a memo is missing.
it.each([
  ['the address needs a memo', new AccountRequiresMemoError('account requires memo', tx.source, 0), NEEDS_MEMO_MESSAGE],
  ['the check was not answered', status(504), MEMO_CHECK_FAILED_MESSAGE],
])('sends nothing, and says so, when %s', async (_case, err, message) => {
  const server = { checkMemoRequired: async () => { throw err }, submitTransaction: jest.fn() }
  const sending = jest.fn()
  const caught = await submitClassic(server, tx, sending).catch((e: unknown) => e)
  expect(caught).not.toBeInstanceOf(UnconfirmedTransactionError)
  expect((caught as Error).message).toBe(message)
  expect(server.submitTransaction).not.toHaveBeenCalled()
  expect(sending).not.toHaveBeenCalled()
})

it('sends nothing, and says so, when the check of the address gets no answer at all', async () => {
  jest.useFakeTimers()
  try {
    const server = { checkMemoRequired: () => new Promise<void>(() => {}), submitTransaction: jest.fn() }
    const caught = submitClassic(server, tx).catch((e: unknown) => (e as Error).message)
    await jest.advanceTimersByTimeAsync(11_000)
    expect(await Promise.race([caught, 'still waiting'])).toBe(MEMO_CHECK_FAILED_MESSAGE)
    expect(server.submitTransaction).not.toHaveBeenCalled()
  } finally {
    jest.useRealTimers()
  }
})

it('has as long for each address that is paid as for one', async () => {
  jest.useFakeTimers()
  try {
    const two = new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
      .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
      .setTimebounds(0, 1_900_000_000)
      .build()
    const server = { checkMemoRequired: () => new Promise<void>((done) => { setTimeout(done, 15_000) }), submitTransaction: async () => ({ hash: 'ab' }) }
    const sent = submitClassic(server, two)
    await jest.advanceTimersByTimeAsync(16_000)
    expect(await sent).toBe('ab')
  } finally {
    jest.useRealTimers()
  }
})

it('gives the hash just before it is sent, and does not ask about the memo twice', async () => {
  const order: unknown[] = []
  const server = {
    checkMemoRequired: async () => { order.push('memo') },
    submitTransaction: async (_tx: unknown, opts: unknown) => { order.push(opts); return { hash: 'ab' } },
  }
  await submitClassic(server, tx, (hash) => order.push(hash))
  expect(order).toEqual(['memo', tx.hash().toString('hex'), { skipMemoRequiredCheck: true }])
})

describe('when Horizon does not answer', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => { jest.useRealTimers() })
  const never = () => new Promise<never>(() => {})

  // Breaks: the payment stands at its passkey for ever, with nothing sent and no word of it.
  it('waits ten seconds to hear whether the address needs a memo, and then sends nothing and says so', async () => {
    const server = { checkMemoRequired: never, submitTransaction: jest.fn() }
    const said = jest.fn()
    void submitClassic(server, tx).catch((err: Error) => said(err.message))
    await jest.advanceTimersByTimeAsync(LOOK_LIMIT_MS)
    expect(said).toHaveBeenCalledWith(MEMO_CHECK_FAILED_MESSAGE)
    expect(server.submitTransaction).not.toHaveBeenCalled()
  })

  // Breaks: a payment that went through is told as not sent, and made again.
  it('waits for the sending itself until Horizon has said what became of it', async () => {
    const ended = jest.fn()
    void submitClassic({ checkMemoRequired: async () => {}, submitTransaction: never }, tx).then(ended, ended)
    await jest.advanceTimersByTimeAsync(10 * 60_000)
    expect(ended).not.toHaveBeenCalled()
  })
})
