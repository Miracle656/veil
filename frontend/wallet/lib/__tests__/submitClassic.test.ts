/**
 * @jest-environment node
 *
 * What Horizon’s answers say about a payment (lib/submitClassic.ts).
 */
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'

import { submitClassic } from '../submitClassic'
import { UnconfirmedTransactionError } from '../txUnconfirmed'

const payer = Keypair.random()
const tx = new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
  .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' }))
  .setTimebounds(0, 1_900_000_000)
  .build()
const answers = (err: unknown) => submitClassic({ submitTransaction: async () => { throw err } }, tx).catch((e: unknown) => e)
const status = (code: number) => Object.assign(new Error(`status ${code}`), { response: { status: code } })

it('gives the hash of one that went through', async () => {
  expect(await submitClassic({ submitTransaction: async () => ({ hash: 'ab' }) }, tx)).toBe('ab')
})

it.each([400, 429])('passes on a refusal as it came: %s', async (code) => {
  const err = status(code)
  expect(await answers(err)).toBe(err)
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
