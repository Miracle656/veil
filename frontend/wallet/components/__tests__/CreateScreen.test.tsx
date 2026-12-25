/** Create wallet (app/page.tsx), on a network that has none yet, in a browser that has one on the other. */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder, PublicKeyCredential: class {} })
// The network is read once, as the page loads.
localStorage.setItem('veil_storage_schema', 'v2-per-network')
localStorage.setItem('veil_network', 'mainnet')

import { StrKey } from '@stellar/stellar-sdk'
import { fireEvent, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../NetworkSwitcher', () => ({ NetworkSwitcher: () => null }))
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({ register: mockRegister }) }))
const mockRegister = jest.fn()

import CreatePage from '../../app/page'
import { clearFeePayer } from '../../lib/feePayer'
import { walletConfig } from '../../lib/network'

let answer: () => Promise<unknown>
const realFetch = globalThis.fetch

beforeEach(() => {
  localStorage.setItem('veil_seen_tutorial', '1')
  for (const network of ['', '_mainnet']) {
    localStorage.setItem(`invisible_wallet_key_id${network}`, 'QUJDRA')
    localStorage.setItem(`invisible_wallet_public_key${network}`, '04')
    localStorage.setItem(`invisible_wallet_address${network}`, StrKey.encodeContract(Buffer.alloc(32, 5)))
  }
  Object.defineProperty(navigator, 'credentials', { value: { get: () => answer() }, configurable: true })
  Object.assign(globalThis, { fetch: async () => ({ ok: false, status: 404 }) })
})
afterEach(() => {
  clearFeePayer()
  localStorage.clear()
  sessionStorage.clear()
  Object.assign(globalThis, { fetch: realFetch })
})

const create = () => fireEvent.click(screen.getByRole('button', { name: 'Create wallet' }))
const gives = (first?: ArrayBuffer) => async () => ({ getClientExtensionResults: () => ({ prf: first ? { results: { first } } : {} }) })

// Breaks: a dismissed prompt leaves the wallet with a random key for good, or with words nobody can act on.
it('makes nothing when the prompt is dismissed and the passkey made testnet’s key, and says what to do', async () => {
  localStorage.setItem('veil_feepayer_mode', 'prf-raw')
  answer = async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }) }
  render(<CreatePage />)
  create()
  expect((await screen.findByRole('alert')).textContent).toBe('Your passkey was not used, so the wallet is not ready yet. Tap Create wallet again and approve it.')
  expect(localStorage.getItem('veil_signer_secret_mainnet')).toBeNull()
  answer = gives(new Uint8Array(32).fill(7).buffer)
  create()
  await screen.findByRole('button', { name: 'Open wallet' })
  expect(localStorage.getItem('veil_feepayer_mode')).toBe('prf-raw')
})

// Breaks: somebody is told to approve a passkey that Veil never asks for here.
it('does not blame the passkey when it was not asked', async () => {
  localStorage.setItem('veil_feepayer_mode', 'random')
  answer = async () => { throw new Error('not asked') }
  render(<CreatePage />)
  create()
  expect((await screen.findByRole('alert')).textContent).toBe('Veil could not make the key of your spending account in this browser, so the wallet is not ready yet.')
  expect(localStorage.getItem('veil_signer_secret_mainnet')).toBeNull()
})

// Breaks: a second passkey is made next to the one that opens the other network's wallet, or the way on is not said.
it('goes on with the passkey of the other network’s wallet when this device has it', async () => {
  for (const key of ['key_id', 'public_key', 'address']) localStorage.removeItem(`invisible_wallet_${key}_mainnet`)
  mockRegister.mockRejectedValueOnce(Object.assign(new Error('already registered'), { name: 'InvalidStateError' }))
  render(<CreatePage />)
  create()
  expect((await screen.findByRole('alert')).textContent).toMatch(/^This device already has your Veil passkey, so it did not make another\./)
  expect(screen.getByRole('link', { name: 'Go on with that one' }).getAttribute('href')).toBe('/lock')
  expect(localStorage.getItem('invisible_wallet_key_id_mainnet')).toBeNull()
})

it('tells the SDK of the other network’s wallet, in its own slots', () => {
  localStorage.setItem('invisible_wallet_key_id', 'testnet’s')
  localStorage.setItem('invisible_wallet_key_id_mainnet', 'mainnet’s')
  expect(walletConfig.storage?.getItem('invisible_wallet_key_id')).toBe('mainnet’s')
  expect(walletConfig.otherWallets?.map((other) => other.getItem('invisible_wallet_key_id'))).toEqual(['testnet’s'])
})
