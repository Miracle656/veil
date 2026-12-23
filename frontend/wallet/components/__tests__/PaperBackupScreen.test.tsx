/**
 * Settings, Paper backup: what it says of the 12 words must be true of the
 * wallet that is open, on its network, and the paper must be enough to come back.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bufferToHex } from '@veil/utils'

const router = { replace: jest.fn(), push: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/settings' }))
jest.mock('../NetworkSwitcher', () => ({ NetworkSwitcher: () => null }))
jest.mock('../../lib/walletConnect', () => ({ useWalletConnect: () => ({ sessions: [], isLoaded: true }) }))
const mockWallet = { getSigners: jest.fn(), addSigner: jest.fn(), deploy: jest.fn() }
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => mockWallet }))
let mockState = 'deployed'
jest.mock('../../lib/walletDeployment', () => ({ ensureWalletDeployed: async () => undefined, getDeploymentState: async () => mockState }))
/** The browser's database, by slot. Its real code is tested in lib/__tests__/recovery.test.ts. */
const mockDb = new Map<string, string>()
jest.mock('../../lib/recovery', () => {
  const real = jest.requireActual('../../lib/recovery')
  const get = async (slot = 'old') => mockDb.get(slot) || null
  const put = async (value: string, slot = 'old') => { mockDb.set(slot, value) }
  return {
    ...real,
    getEncryptedMnemonic: get,
    storeEncryptedMnemonic: put,
    saveWordsOf: (wallet: string, words: unknown) => put(words ? JSON.stringify(words) : '', wallet),
    readWordsOf: async (wallet: string) => {
      const own = await get(wallet)
      if (own) return JSON.parse(own)
      const old = await get()
      return old && { encrypted: old, publicKey: null }
    },
  }
})

import SettingsPage from '../../app/settings/page'
import { deriveP256KeyPair, encryptMnemonic } from '../../lib/recovery'
import { walletSession } from '../../lib/walletStorage'

// A published BIP-39 test vector.
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow'
const WORDS = bufferToHex(deriveP256KeyPair(PHRASE).publicKey)
const PASSKEY = '04' + '01'.repeat(64)
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 6))

async function open(wallet: string, signers: string[]) {
  mockWallet.getSigners.mockResolvedValue(signers.map((publicKey, index) => ({ index, publicKey })))
  walletSession.setItem('invisible_wallet_address', wallet)
  walletSession.setItem('veil_signer_secret', Keypair.random().secret())
  render(<SettingsPage />)
  await waitFor(() => expect(mockWallet.getSigners).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: /^Paper backup/ }))
}
/** The address as it is shown: in fours, which a reader copies from. */
const shows = (wallet: string) => [...document.querySelectorAll('.veil-address')].some((a) => a.textContent === wallet)

beforeEach(() => { mockDb.clear(); jest.clearAllMocks(); mockState = 'deployed' })
afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear() })

// Breaks: words that only open the testnet wallet, or the first of two, are called a backup of this one, and the phone is then lost.
it('calls it configured only when this wallet’s own contract lists the words', async () => {
  mockDb.set(WALLET, JSON.stringify({ encrypted: 'x', publicKey: WORDS }))
  await open(WALLET, [PASSKEY, WORDS])
  expect(await screen.findByText('Backup Configured')).toBeTruthy()

  cleanup()
  await open(WALLET, [PASSKEY])
  expect(await screen.findByText('These words do not open this wallet')).toBeTruthy()
  expect(screen.queryByText('Backup Configured')).toBeNull()

  cleanup()
  await open(OTHER, [PASSKEY])
  expect(await screen.findByRole('button', { name: 'Generate Recovery Phrase' })).toBeTruthy()
  expect(screen.queryByText('Backup Configured')).toBeNull()
})

it('says so for a wallet that is not on Stellar yet', async () => {
  mockState = 'undeployed'
  mockDb.set(WALLET, JSON.stringify({ encrypted: 'x', publicKey: WORDS }))
  walletSession.setItem('invisible_wallet_address', WALLET)
  render(<SettingsPage />)
  fireEvent.click(await screen.findByRole('button', { name: /^Paper backup/ }))
  expect(await screen.findByText('These words do not open this wallet')).toBeTruthy()
})

// Breaks: the words kept before there was a place per wallet are taken for this wallet's, or lost.
it.each([[true], [false]])('checks words kept the old way when they are shown (this wallet’s: %s)', async (mine) => {
  mockDb.set('old', await encryptMnemonic(PHRASE, 'pass'))
  await open(WALLET, mine ? [PASSKEY, WORDS] : [PASSKEY])
  expect(await screen.findByText('Not known yet if these words open this wallet')).toBeTruthy()
  fireEvent.change(screen.getByPlaceholderText('Enter your encryption passphrase'), { target: { value: 'pass' } })
  fireEvent.click(screen.getByRole('button', { name: 'Reveal' }))
  expect(await screen.findByText(mine ? 'Backup Configured' : 'These words do not open this wallet', undefined, { timeout: 4000 })).toBeTruthy()
  expect(mockDb.has(WALLET)).toBe(mine)
  expect(mockDb.get('old')).toBeTruthy()
})

// Breaks: somebody writes down the 12 words, loses the phone, and is asked for an address nobody told them to write.
it('shows the wallet’s address beside the words, whole, and again once they work', async () => {
  await open(WALLET, [PASSKEY])
  fireEvent.click(await screen.findByRole('button', { name: 'Generate Recovery Phrase' }))
  expect(shows(WALLET)).toBe(true)
  expect(screen.getByText(/You need both to get your wallet back/)).toBeTruthy()

  mockWallet.addSigner.mockImplementation(async (_: unknown, publicKey: Uint8Array) => {
    mockWallet.getSigners.mockResolvedValue([{ index: 0, publicKey: PASSKEY }, { index: 1, publicKey: bufferToHex(publicKey) }])
    return { signerIndex: 1 }
  })
  fireEvent.change(screen.getByPlaceholderText(/Enter a secure password/), { target: { value: 'pass' } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirm & Register Signer' }))
  expect(await screen.findByText('Backup Configured', undefined, { timeout: 4000 })).toBeTruthy()
  expect(shows(WALLET)).toBe(true)
  expect(mockDb.has(WALLET)).toBe(true)
})
