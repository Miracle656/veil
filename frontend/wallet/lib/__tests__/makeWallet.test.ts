/** Making a wallet for somebody who takes real money with it (lib/makeWallet.ts): its spending key has to come back with the passkey. */
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { TextDecoder, TextEncoder, PublicKeyCredential: class {} })
localStorage.setItem('veil_storage_schema', 'v2-per-network')
localStorage.setItem('veil_network', 'mainnet')

import { Keypair } from '@stellar/stellar-sdk'

jest.mock('../supabase', () => ({ trackWalletCreated: jest.fn() }))

import { clearFeePayer, keepableSpendingAccount } from '../feePayer'
import { WalletNotReady, makeWallet } from '../makeWallet'
import { trackWalletCreated } from '../supabase'

const SEED = new Uint8Array(32).fill(7)
let answer: () => Promise<unknown>
const gives = (first?: Uint8Array) => async () => ({ getClientExtensionResults: () => ({ prf: first ? { results: { first } } : {} }) })
const closed = async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }) }
const register = jest.fn(async () => {
  localStorage.setItem('invisible_wallet_key_id_mainnet', 'QUJDRA')
  localStorage.setItem('invisible_wallet_public_key_mainnet', '04')
  localStorage.setItem('invisible_wallet_address_mainnet', 'CWALLET')
  return {}
})
const make = () => makeWallet(register, { key: 'comes-back' })
const realFetch = globalThis.fetch

beforeEach(() => {
  jest.clearAllMocks()
  Object.defineProperty(navigator, 'credentials', { value: { get: () => answer() }, configurable: true })
  Object.assign(globalThis, { fetch: async () => ({ ok: false, status: 404 }) })
})
afterEach(() => {
  clearFeePayer()
  localStorage.clear()
  sessionStorage.clear()
  Object.assign(globalThis, { fetch: realFetch })
})

it('makes one passkey, and the spending key from it', async () => {
  answer = gives(SEED)
  const { address, spending } = await make()
  expect(address).toBe('CWALLET')
  expect(spending.publicKey()).toBe(Keypair.fromRawEd25519Seed(Buffer.from(SEED)).publicKey())
  expect(keepableSpendingAccount()).toBe(spending.publicKey())
  expect(sessionStorage.getItem('invisible_wallet_address_mainnet')).toBe('CWALLET')
  expect(localStorage.getItem('veil_signer_secret_mainnet')).toBeNull()
  expect(trackWalletCreated).toHaveBeenCalledWith('CWALLET', spending.publicKey())
})

// Breaks: Safari refuses the passkey, because it was asked for after something was waited for.
it('asks for the new passkey at once', () => {
  answer = gives(SEED)
  void make()
  expect(register).toHaveBeenCalledTimes(1)
})

// Breaks: a prompt closed once puts real money on a key that is only in this browser.
it('makes no key when the second prompt is closed, and goes on from there with the same passkey', async () => {
  answer = closed
  await expect(make()).rejects.toEqual(expect.objectContaining({ why: 'passkey' }))
  expect(localStorage.getItem('veil_signer_secret_mainnet')).toBeNull()
  expect(localStorage.getItem('veil_feepayer_mode')).toBeNull()
  answer = gives(SEED)
  const { spending } = await make()
  expect(register).toHaveBeenCalledTimes(1)
  expect(spending.publicKey()).toBe(Keypair.fromRawEd25519Seed(Buffer.from(SEED)).publicKey())
})

it('makes no key when the passkey cannot bring it back', async () => {
  for (const cannot of [gives(), async () => { throw new Error('not supported') }]) {
    answer = cannot
    await expect(make()).rejects.toEqual(expect.objectContaining({ why: 'only-here' }))
    expect(localStorage.getItem('veil_signer_secret_mainnet')).toBeNull()
  }
})

it('makes one of this browser’s own for test money, once the prompt was answered', async () => {
  answer = closed
  await expect(makeWallet(register, { key: 'asked' })).rejects.toEqual(expect.objectContaining({ why: 'passkey' }))
  expect(localStorage.getItem('veil_signer_secret_mainnet')).toBeNull()
  answer = gives()
  await makeWallet(register, { key: 'asked' })
  expect(localStorage.getItem('veil_signer_secret_mainnet')).not.toBeNull()
})

it('makes one all the same where that was not asked for', async () => {
  answer = gives()
  const { spending } = await makeWallet(register)
  expect(localStorage.getItem('veil_signer_secret_mainnet')).toBe(spending.secret())
  expect(new WalletNotReady('key').name).toBe('WalletNotReady')
})
