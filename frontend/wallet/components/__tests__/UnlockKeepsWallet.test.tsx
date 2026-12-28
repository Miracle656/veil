/** Unlocking (app/lock) never puts another wallet in the place of the one that is stored here. */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { StrKey, rpc as SorobanRpc } from '@stellar/stellar-sdk'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockGo = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockGo, replace: mockGo }) }))
jest.mock('../NetworkSwitcher', () => ({ NetworkSwitcher: () => null }))
jest.mock('../../lib/testMoney', () => ({ fillTestAccount: async () => {} }))

import { computeWalletAddress } from '@veil/sdk'
import LockPage from '../../app/lock/page'
import { resetFeePayer } from '../../lib/feePayer'
import { NETWORKS } from '../../lib/network'
import { deriveP256KeyPair } from '../../lib/recovery'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const ADDRESS = 'invisible_wallet_address'
const asked = () => jest.spyOn(SorobanRpc.Server.prototype, 'getContractData')

/** A wallet that came back with its 12 words: its key was added to it, so its address does not come from that key. */
const backFromItsWords = () => {
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  walletLocal.setItem('invisible_wallet_public_key', Buffer.from(deriveP256KeyPair(PHRASE).publicKey).toString('hex'))
}
const unlock = async () => {
  render(<LockPage />)
  const button = await screen.findByRole('button', { name: 'Unlock with passkey' })
  await act(async () => { fireEvent.click(button) })
  await waitFor(() => expect(mockGo).toHaveBeenCalledWith('/dashboard'))
}

beforeEach(() => {
  mockGo.mockClear()
  resetFeePayer()
  localStorage.clear()
  sessionStorage.clear()
  global.fetch = jest.fn(async () => ({ ok: false, status: 404 })) as unknown as typeof fetch
})
afterEach(() => jest.restoreAllMocks())

// Breaks: one unlock while Stellar is down changes the address of the wallet, and what is in it looks gone.
it.each([
  ['does not answer', 'Request failed with status code 503'],
  ['does not find it now', `Contract data not found. Contract: ${WALLET}`],
])('keeps its address when Stellar %s', async (_how, error) => {
  asked().mockRejectedValue(new Error(error))
  backFromItsWords()
  walletLocal.setItem(ADDRESS, WALLET)
  await unlock()
  expect(walletLocal.getItem(ADDRESS)).toBe(WALLET)
  expect(walletSession.getItem(ADDRESS)).toBe(WALLET)
})

// Breaks: a wallet whose storage was moved while the browser was on the other network opens at an address that cannot be here.
it('works the address out again when the one that is stored is the other network\u2019s', async () => {
  asked().mockRejectedValue(new Error('Contract data not found'))
  backFromItsWords()
  const { factoryContractId, networkPassphrase } = NETWORKS.mainnet
  const there = computeWalletAddress(factoryContractId, deriveP256KeyPair(PHRASE).publicKey, networkPassphrase)
  walletLocal.setItem(ADDRESS, there)
  await unlock()
  const here = walletLocal.getItem(ADDRESS)
  expect(here).not.toBe(there)
  expect(here && StrKey.isValidContract(here)).toBe(true)
  expect(walletSession.getItem(ADDRESS)).toBe(here)
})

it('still works the address out when none is stored', async () => {
  asked().mockRejectedValue(new Error('Contract data not found'))
  backFromItsWords()
  await unlock()
  const made = walletLocal.getItem(ADDRESS)
  expect(made && StrKey.isValidContract(made)).toBe(true)
  expect(walletSession.getItem(ADDRESS)).toBe(made)
})
