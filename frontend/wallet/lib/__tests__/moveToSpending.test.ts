/**
 * @jest-environment jsdom
 *
 * A wallet that came back with its 12 words has a new spending account, which
 * pays the fee of moving money out of the wallet's own address. While nobody
 * has sent it anything it is not on Stellar, and the screen has to say so.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Horizon, Keypair, NotFoundError } from '@stellar/stellar-sdk'

import { PHRASE_KEY_ID } from '../feePayer'
import { EMPTY_WALLET_MESSAGE } from '../horizonError'
import { loadSpendingAccount, moveAssetToSpending } from '../moveToSpending'
import { walletLocal } from '../walletStorage'

const spending = Keypair.random()
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  walletLocal.setItem('veil_signer_secret', spending.secret())
  jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockRejectedValue(new NotFoundError('Not Found', { status: 404 } as never))
})
afterEach(() => void jest.restoreAllMocks())

// Breaks: money is in the wallet's address, and the screen says the wallet has none, or "Account not found".
it('says which account needs a little XLM first, when the words opened a new one', async () => {
  walletLocal.setItem('invisible_wallet_key_id', PHRASE_KEY_ID)
  await expect(loadSpendingAccount()).rejects.toThrow(`Send 2 XLM to ${spending.publicKey()} first`)
})

it('says what it always said to a wallet with a passkey', async () => {
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  await expect(loadSpendingAccount()).rejects.toThrow(EMPTY_WALLET_MESSAGE)
})

// Breaks: a trustline is sent and paid for, and then the screen says that nothing was sent.
it('sends nothing at all when the words are needed again', async () => {
  walletLocal.setItem('invisible_wallet_key_id', PHRASE_KEY_ID)
  const sent = jest.spyOn(Horizon.Server.prototype, 'submitTransaction')
  await expect(moveAssetToSpending({ code: 'USDC', issuer: spending.publicKey(), balance: '2' } as never, 'C')).rejects.toThrow(/needs your 12 words again/)
  expect(Horizon.Server.prototype.loadAccount).not.toHaveBeenCalled()
  expect(sent).not.toHaveBeenCalled()
})
