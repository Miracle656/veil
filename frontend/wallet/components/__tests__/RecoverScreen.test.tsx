/**
 * Recovery with a paper phrase, through the screen itself: the wallet's spending
 * key must be the one made from that phrase, and must still be after a lock.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { rpc as SorobanRpc, StrKey, xdr } from '@stellar/stellar-sdk'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const push = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: push }) }))
// It asks the server whether mainnet is set up, which is not what is tested here.
jest.mock('../NetworkSwitcher', () => ({ NetworkSwitcher: () => null }))

import RecoverPage from '../../app/recover/page'
import { clearFeePayer, ensureFeePayer, resetFeePayer } from '../../lib/feePayer'
import { deriveP256KeyPair } from '../../lib/recovery'
import { walletLocal } from '../../lib/walletStorage'

// The published BIP-39 test vectors.
const PHRASES = [
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  'legal winner thank year wave sausage worth useful legal winner thank yellow',
]
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))

/** The contract's `get_signers` answer: this phrase's key is the wallet's only signer. */
const signersOf = (phrase: string) => ({
  transactionData: {},
  result: {
    retval: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(0), val: xdr.ScVal.scvBytes(Buffer.from(deriveP256KeyPair(phrase).publicKey)) }),
    ]),
  },
})

async function recoverWith(phrase: string): Promise<string> {
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockResolvedValue(signersOf(phrase) as never)
  const { container, unmount } = render(<RecoverPage />)
  fireEvent.click(screen.getByRole('button', { name: 'Paper Backup' }))
  fireEvent.change(container.querySelector('input')!, { target: { value: WALLET } })
  fireEvent.change(container.querySelector('textarea')!, { target: { value: phrase } })
  fireEvent.click(screen.getByRole('button', { name: /^Recover/ }))
  await waitFor(() => expect(walletLocal.getItem('invisible_wallet_address')).toBe(WALLET))
  await waitFor(() => expect(walletLocal.getItem('veil_signer_secret')).not.toBeNull())
  unmount()
  return walletLocal.getItem('veil_signer_secret')!
}

afterEach(() => jest.restoreAllMocks())

it('gives each phrase its own spending key, which Home then keeps', async () => {
  const keys: string[] = []
  for (const phrase of PHRASES) {
    resetFeePayer()
    localStorage.clear()
    sessionStorage.clear()
    const fromPhrase = await recoverWith(phrase)
    // Home asks for the key as it loads, here in a new session.
    clearFeePayer()
    expect((await ensureFeePayer(undefined, { passive: true }))!.secret()).toBe(fromPhrase)
    expect(walletLocal.getItem('veil_signer_secret')).toBe(fromPhrase)
    keys.push(fromPhrase)
  }
  expect(keys[0]).not.toBe(keys[1])
})
