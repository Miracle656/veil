/**
 * A wallet whose contract takes no approval from this website, as one that the phone
 * app set up. Settings, Names and an asset's page then offer nothing that can only
 * fail, ask for no passkey for it, and say where it is done instead.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn() }
const mockSearch = new URLSearchParams()
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter, usePathname: () => '/settings', useParams: () => ({ code: 'XLM' }), useSearchParams: () => mockSearch,
}))
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('../NetworkSwitcher', () => ({ NetworkSwitcher: () => null }))
jest.mock('../../lib/walletConnect', () => ({ useWalletConnect: () => ({ sessions: [], isLoaded: true }) }))
const mockWallet = { getSigners: jest.fn(async () => [{ index: 0, publicKey: '04' + '01'.repeat(64) }, { index: 1, publicKey: '04' + '02'.repeat(64) }]), setGuardian: jest.fn(), addSigner: jest.fn(), deploy: jest.fn() }
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => mockWallet }))
let mockSetup = 'android-app'
jest.mock('../../lib/walletDeployment', () => ({
  ...jest.requireActual('../../lib/walletDeployment'),
  ensureWalletDeployed: async () => undefined,
  getDeploymentState: async () => 'deployed',
  getWalletSetup: async () => mockSetup,
}))
jest.mock('../../lib/guardian', () => ({ ...jest.requireActual('../../lib/guardian'), readGuardian: async () => null, readPendingRecovery: async () => null }))
jest.mock('../../lib/assistantAllowance', () => ({ ...jest.requireActual('../../lib/assistantAllowance'), readAssistantAllowance: async () => null }))
const mockChain: { is: string; plan: object | null; registry: string | null } = { is: 'unavailable', plan: null, registry: null }
const mockAsked = jest.fn()
jest.mock('../../lib/namesPurchase', () => ({
  ...jest.requireActual('../../lib/namesPurchase'),
  checkNameAvailability: async (...args: unknown[]) => {
    mockAsked(...args)
    return mockChain.is
  },
  foreignPlatformOrigin: async () => (mockSetup === 'android-app' ? 'android:apk-key-hash:x' : null),
  planFunding: async () => mockChain.plan,
  namesContractId: () => mockChain.registry,
}))
jest.mock('../../lib/passkeySigner', () => ({ ...jest.requireActual('../../lib/passkeySigner'), getFeePayerKeypair: () => mockKey }))

import AgentPage from '../../app/settings/agent/page'
import NamesPage from '../../app/names/page'
import PasskeysPage from '../../app/settings/passkeys/page'
import SettingsPage from '../../app/settings/page'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const mockKey = Keypair.random()
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 5))
const text = () => document.body.textContent!
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)) })
const PHONE = /takes changes only from the Veil app on your phone/

beforeEach(() => {
  mockSetup = 'android-app'
  Object.assign(mockChain, { is: 'unknown', plan: null, registry: null })
  walletLocal.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('veil_signer_secret', mockKey.secret())
})
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); jest.clearAllMocks() })

const ELSEWHERE = ['android-app', 'another-passkey', 'other-settings']

it.each(ELSEWHERE)('Passkeys lists the keys and changes none of them (%s)', async (setup) => {
  mockSetup = setup
  render(<PasskeysPage />)
  await screen.findByText('#0')
  await waitFor(() => expect(screen.getByRole('note').textContent).toContain('passkeys cannot be added or removed on this website'))
  expect(screen.queryByRole('button', { name: /Add passkey|Replace|Remove/ })).toBeNull()
  expect(text()).not.toMatch(/from this website only|the Veil mobile app cannot sign/)
})

it('Passkeys is as it was for a wallet of this website', async () => {
  mockSetup = 'this-website'
  render(<PasskeysPage />)
  await waitFor(() => expect(text()).toContain('The wallet accepts passkeys from this website only'))
  expect(screen.getByRole('button', { name: 'Add passkey' })).toBeTruthy()
  expect(screen.queryByRole('note')).toBeNull()
})

async function openSection(name: RegExp) {
  render(<SettingsPage />)
  await settle()
  fireEvent.click(screen.getByRole('button', { name }))
  await settle()
}

// Breaks: somebody writes 12 words down and keeps a paper that never opens this wallet.
it.each(ELSEWHERE)('Paper backup makes no words (%s)', async (setup) => {
  mockSetup = setup
  await openSection(/^Paper backup/)
  expect(text()).toContain('words made here would never open it')
  expect(screen.queryByRole('button', { name: /Generate|Make 12 words/ })).toBeNull()
})

it('Paper backup makes no words before the wallet was read, and does for a wallet of this website', async () => {
  mockSetup = 'unknown'
  await openSection(/^Paper backup/)
  expect((screen.getByRole('button', { name: 'Generate Recovery Phrase' }) as HTMLButtonElement).disabled).toBe(true)
  expect(text()).toContain('Stellar did not answer')
  cleanup()
  mockSetup = 'this-website'
  await openSection(/^Paper backup/)
  expect((screen.getByRole('button', { name: 'Generate Recovery Phrase' }) as HTMLButtonElement).disabled).toBe(false)
})

// Breaks: a second passkey is taken for a way back to the money that came in.
it('says of a second passkey that it opens the wallet’s own address, and not the spending account', async () => {
  await openSection(/^Paper backup/)
  expect(text()).toContain('It opens your wallet’s own address, and not your spending account.')
  cleanup()
  render(<PasskeysPage />)
  await waitFor(() => expect(text()).toContain('It opens your wallet’s own address, and not your spending account.'))
  expect(text()).toContain('It does not open your spending account (G…)')
  expect(text()).not.toMatch(/back in/)
})

it('Settings promises no guardian and no words that their page then refuses', async () => {
  render(<SettingsPage />)
  await settle()
  for (const name of [/^Guardian recovery/, /^Paper backup/]) expect(screen.getByRole('button', { name }).textContent).toContain('Not on this website for your wallet')
  cleanup()
  mockSetup = 'this-website'
  render(<SettingsPage />)
  await settle()
  expect(screen.getByRole('button', { name: /^Paper backup/ }).textContent).toContain('Generate an offline 12-word recovery phrase for emergencies')
})

it.each(ELSEWHERE)('Guardian recovery has no form (%s)', async (setup) => {
  mockSetup = setup
  await openSection(/^Guardian recovery/)
  expect(text()).toContain('a guardian cannot be set on this website')
  expect(screen.queryByRole('button', { name: /Set guardian/ })).toBeNull()
  expect(screen.queryByPlaceholderText('G...')).toBeNull()
  // Being somebody else's guardian takes the spending account alone.
  expect(screen.getByRole('button', { name: 'Initiate recovery' })).toBeTruthy()
})

it('Settings shows the spending address first, and says who can use the other one', async () => {
  render(<SettingsPage />)
  await settle()
  expect(text()).toContain(mockKey.publicKey().slice(-8))
  expect(text()).toContain('Only the Veil app on your phone can move what is in your wallet’s own address. Receive with your spending address.')
})

it('the assistant is given no allowance, and nobody is told to try again', async () => {
  render(<AgentPage />)
  await waitFor(() => expect(text()).toMatch(PHONE))
  expect(screen.queryByRole('button', { name: /Give the allowance|Add this top-up/ })).toBeNull()
  expect(text()).not.toMatch(/Your wallet itself enforces/)
  cleanup()
  mockSetup = 'this-website'
  render(<AgentPage />)
  expect(await screen.findByRole('button', { name: 'Give the allowance' })).toBeTruthy()
})

describe('Names', () => {
  const look = async () => {
    render(<NamesPage />)
    await settle()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'chioma' } })
    await act(async () => { await new Promise((done) => setTimeout(done, 500)) })
  }
  const claim = () => screen.getByRole('button', { name: /Claim|Not live yet|Could not check|Not enough/ }) as HTMLButtonElement

  // Breaks: a button for 5 USDC on a page that says the registry is not running.
  it('sells nothing while the registry is not running', async () => {
    await look()
    expect(claim().disabled).toBe(true)
    expect(claim().textContent).toBe('Not live yet')
    expect(text()).not.toMatch(/fee-payer|Try again in a moment/)
  })

  it('are bought by the spending account when that holds enough, and it is said to whom they point', async () => {
    Object.assign(mockChain, { is: 'insufficient_funds', registry: 'C', plan: { priceStroops: 80_000_000n, walletStroops: 0n, feePayerStroops: 90_000_000n, topUpStroops: 80_000_000n, short: false } })
    await look()
    expect(claim().disabled).toBe(false)
    expect(claim().textContent).toMatch(/^Claim with your spending account for/)
    expect(text()).toContain('Your spending account buys the name instead, and the name points to that account.')
    // So a name that points there is theirs.
    expect(mockAsked).toHaveBeenLastCalledWith(WALLET, expect.any(String), 1, mockKey.publicKey())
    expect(text()).not.toMatch(/fee-payer|later from mobile/)
    cleanup()
    mockChain.plan = { priceStroops: 80_000_000n, walletStroops: 70_000_000n, feePayerStroops: 20_000_000n, topUpStroops: 10_000_000n, short: false }
    await look()
    expect(claim().disabled).toBe(true)
  })
})
