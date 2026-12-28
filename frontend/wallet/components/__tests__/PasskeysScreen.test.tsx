/**
 * Settings, Passkeys: what one tap does to the keys that open a wallet. The SDK
 * is fake, so that "something was sent" can be seen.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const router = { replace: jest.fn(), push: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/settings/passkeys' }))
const mockWallet = {
  getSigners: jest.fn(),
  removeSigner: jest.fn(async (..._: unknown[]) => undefined),
  registerAdditionalSigner: jest.fn(async (..._: unknown[]) => ({ status: 'active', signerIndex: 0 })),
  deploy: jest.fn(),
}
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => mockWallet }))
jest.mock('../../lib/walletDeployment', () => ({ ensureWalletDeployed: async () => undefined, getDeploymentState: async () => 'deployed', getWalletSetup: async () => 'this-website' }))
let mockKept: { publicKey: string | null } | null = null
jest.mock('../../lib/recovery', () => ({ ...jest.requireActual('../../lib/recovery'), readWordsOf: async () => mockKept }))

import PasskeysPage from '../../app/settings/passkeys/page'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const key = (n: number) => '04' + n.toString(16).padStart(2, '0').repeat(64)
const [LOST, OWN, WORDS] = [key(1), key(2), key(3)]
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))
const account = Keypair.random()

async function open(signers: [number, string][], { byWords = false } = {}) {
  mockWallet.getSigners.mockResolvedValue(signers.map(([index, publicKey]) => ({ index, publicKey })))
  walletLocal.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletLocal.setItem('invisible_wallet_public_key', OWN)
  walletLocal.setItem('invisible_wallet_key_id', byWords ? 'recovery' : 'QUJDRA')
  walletSession.setItem('veil_signer_secret', account.secret())
  render(<PasskeysPage />)
  await screen.findByText(`#${signers[0][0]}`)
}
const row = (n: number) => within(screen.getByText(`#${n}`).closest('.card-md') as HTMLElement)
const bin = (n: number) => screen.getByRole('button', { name: `Remove passkey #${n}` })
const nothingSent = () => {
  expect(mockWallet.removeSigner).not.toHaveBeenCalled()
  expect(mockWallet.registerAdditionalSigner).not.toHaveBeenCalled()
}

beforeEach(() => { jest.clearAllMocks(); mockKept = null })
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

// Breaks: one tap on the bin takes a key off the wallet for good, with no question and, with the words, no prompt.
it('sends nothing at the first tap, and says what goes', async () => {
  await open([[0, LOST], [1, OWN]])
  fireEvent.click(bin(0))
  nothingSent()
  expect(row(0).getByText(/cannot open the wallet with it after this.*12 words, here or in another browser/)).toBeTruthy()
  fireEvent.click(row(0).getByRole('button', { name: 'Keep it' }))
  expect(screen.queryByRole('button', { name: 'Yes, remove it' })).toBeNull()
  nothingSent()
  fireEvent.click(bin(0))
  fireEvent.click(row(0).getByRole('button', { name: 'Yes, remove it' }))
  await screen.findByText(/Passkey #0 removed/)
  expect(mockWallet.removeSigner.mock.calls[0][1]).toBe(0)
})

// Breaks: somebody who has only their 12 words removes the words, and nothing opens the wallet any more.
it('does not let a wallet that is open with its words remove them, and calls them by their name', async () => {
  await open([[0, LOST], [1, OWN]], { byWords: true })
  expect(row(1).getByText('Your 12 words')).toBeTruthy()
  expect(screen.queryByText('This device')).toBeNull()
  expect((bin(1) as HTMLButtonElement).disabled).toBe(true)
  expect(row(1).queryByRole('button', { name: 'Replace' })).toBeNull()
  expect((bin(0) as HTMLButtonElement).disabled).toBe(false)
})

it('names the words in the browser where they were made, and says the paper is of no use after', async () => {
  mockKept = { publicKey: WORDS }
  await open([[0, OWN], [1, WORDS]])
  expect(await row(1).findByText('Your 12 words')).toBeTruthy()
  expect(row(0).getByText('This device')).toBeTruthy()
  fireEvent.click(bin(1))
  expect(row(1).getByText(/of no use for this wallet/)).toBeTruthy()
})

// Breaks: the lost phone's key goes first, and then the live contract has no free place for the new passkey.
it('says before a removal when the wallet may then take no new key, and offers the swap in its place', async () => {
  await open([[0, LOST], [1, OWN]])
  fireEvent.click(bin(0))
  expect(screen.getByText(/may never take another passkey, or 12 words.*choose Replace/)).toBeTruthy()
  fireEvent.click(row(0).getByRole('button', { name: 'Replace' }))
  nothingSent()
  fireEvent.click(row(0).getByRole('button', { name: 'Yes, replace it' }))
  await screen.findByText(/new passkey is in place of #0/)
  expect(mockWallet.registerAdditionalSigner.mock.calls[0][1]).toEqual({ replaces: LOST })

  cleanup()
  await open([[0, OWN], [1, LOST]])
  fireEvent.click(bin(1))
  expect(screen.queryByText(/may never take another passkey/)).toBeNull()
})

// Breaks: the money moved with the words leaves Home once the new passkey opens the wallet, and this page said it would stay.
it('tells somebody with the words what a new passkey does not show', async () => {
  walletLocal.setItem('veil_signer_public_key', account.publicKey())
  await open([[0, LOST], [1, OWN]], { byWords: true })
  expect(screen.getByRole('note').textContent).toContain(account.publicKey())
  expect(screen.queryByText(/your fee account stay as they are/)).toBeNull()
})

// Breaks: the words were made here before there was a place per wallet, this page cannot name them, and says that they are of another browser.
it('does not say that unnamed words are of another browser', async () => {
  mockKept = { publicKey: null }
  await open([[0, OWN], [1, WORDS]])
  fireEvent.click(bin(1))
  expect(row(1).getByText(/If you ever made 12 words, here or in another browser, this can be them/)).toBeTruthy()
  fireEvent.click(row(1).getByRole('button', { name: 'Replace' }))
  expect(row(1).getByText(/If you ever made 12 words, here or in another browser, this can be them/)).toBeTruthy()
})
