/**
 * @jest-environment jsdom
 *
 * Wallets recovered from a paper phrase once all got one spending key, made
 * from the word they store as a passkey id. lib/walletStorage.ts forgets that
 * key when it loads, so no screen can sign with it or show its address.
 */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Keypair } from '@stellar/stellar-sdk'

import { deriveFeePayerKeypair } from '../deriveFeePayer'

const SECRET = 'veil_signer_secret'
const ADDRESS = 'veil_signer_public_key'

const load = () => jest.isolateModules(() => void require('../walletStorage'))

/** Stores a spending key as the wallet does, in a network's slot: testnet's has no suffix. */
function store(area: Storage, key: Keypair, suffix = '') {
  area.setItem(SECRET + suffix, key.secret())
  area.setItem(ADDRESS + suffix, key.publicKey())
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

it('forgets the shared key in every place it was stored', async () => {
  const shared = await deriveFeePayerKeypair('recovery')
  for (const suffix of ['', '_mainnet']) {
    store(localStorage, shared, suffix)
    store(sessionStorage, shared, suffix)
  }
  load()
  const left = JSON.stringify([{ ...localStorage }, { ...sessionStorage }])
  expect(left).not.toContain(shared.secret())
  expect(left).not.toContain(shared.publicKey())
})

it('leaves every other key alone', async () => {
  const shared = await deriveFeePayerKeypair('recovery')
  const own = Keypair.random()
  store(localStorage, own, '_mainnet')
  store(sessionStorage, own, '_mainnet')
  store(localStorage, shared)
  load()
  expect(localStorage.getItem(`${SECRET}_mainnet`)).toBe(own.secret())
  expect(sessionStorage.getItem(`${ADDRESS}_mainnet`)).toBe(own.publicKey())
  expect(localStorage.getItem(SECRET)).toBeNull()
})
