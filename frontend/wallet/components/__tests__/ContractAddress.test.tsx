/**
 * The contract address on Receive (app/receive) and "Wallet created"
 * (app/page.tsx). On mainnet these two show it only once the wallet is set up
 * for this website. On testnet they always do.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Keypair, StrKey, rpc as SorobanRpc } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
// The wallet's network, which a test can turn to mainnet.
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  return {
    ...real,
    chosen,
    getNetwork: () => ({ ...real.NETWORKS[chosen.name], rpcUrl: 'https://rpc.invalid' }),
    getNetworkName: () => chosen.name,
  }
})
jest.mock('../../lib/fetchPrice', () => ({ fetchPrice: async () => null }))
jest.mock('../../lib/supabase', () => ({ trackWalletCreated: () => {} }))
jest.mock('qrcode.react', () => ({ QRCodeCanvas: () => null }))

/** What making a wallet leaves in this browser. */
let mockRegister: () => void = () => {}
let mockSpending: unknown
jest.mock('@veil/sdk', () => ({
  ...jest.requireActual('@veil/sdk'),
  useInvisibleWallet: () => ({ register: async () => { mockRegister(); return {} } }),
}))
jest.mock('../../lib/feePayer', () => ({
  ...jest.requireActual('../../lib/feePayer'),
  ensureFeePayer: async () => mockSpending,
}))

import OnboardingPage from '../../app/page'
import ReceivePage from '../../app/receive/page'
import { walletLocal, walletSession } from '../../lib/walletStorage'
import {
  androidSettings,
  bytes,
  contractAt,
  ledgerWith,
  newPasskey,
  websiteSettings,
  type Kept,
} from '../../lib/__tests__/fixtures/mainnetWallet'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7))
const SHORT = `${WALLET.slice(0, 6)}…${WALLET.slice(-6)}`
const spending = Keypair.random()
const mine = newPasskey()

const NOT_READY = 'Your contract address is not ready yet. Receive with your spending address.'
const NOT_READ = 'Veil could not read your wallet on Stellar just now. Receive with your spending address.'

const notShown: [string, Kept | null | 'unreadable', string][] = [
  ['not set up yet', null, NOT_READY],
  [
    'made in the Android app',
    androidSettings(mine),
    'This wallet was set up by the Android app, which shows its contract address. Here, receive with your spending address.',
  ],
  [
    'set up with other settings',
    { ...websiteSettings(mine), Origin: bytes('https://elsewhere.example') },
    "Do not send money to this wallet's contract address. Receive with your spending address instead.",
  ],
  [
    'not this passkey’s',
    websiteSettings(newPasskey()),
    "This browser's passkey is not one of this wallet's passkeys. Open Veil on the device you use for this wallet, or recover it here.",
  ],
  ['not readable just now', 'unreadable', NOT_READ],
]

let reads: jest.SpyInstance
const holds = (held: Kept | null | 'unreadable') => {
  if (held === 'unreadable') reads.mockRejectedValue(new Error('fetch failed'))
  else reads.mockImplementation(ledgerWith(...(held ? [contractAt(WALLET, held)] : [])))
}
const mainnetHolds = (held: Kept | null | 'unreadable') => {
  chosenNetwork.name = 'mainnet'
  holds(held)
}
/** As this page writes them into a wallet, wherever it is open. */
const pageSettings = (...passkeys: string[]): Kept => ({ ...websiteSettings(...passkeys), RpId: bytes(window.location.hostname), Origin: bytes(window.location.origin) })
/** Let every answer already given land. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const page = () => document.body.textContent ?? ''

beforeEach(() => {
  chosenNetwork.name = 'testnet'
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('veil_seen_tutorial', '1')
  reads = jest.spyOn(SorobanRpc.Server.prototype, 'getLedgerEntries').mockRejectedValue(new Error('not expected'))
})
afterEach(() => jest.restoreAllMocks())

describe('Receive', () => {
  const copyRow = () => screen.queryByRole('button', { name: 'Copy contract address' })
  beforeEach(() => {
    walletSession.setItem('invisible_wallet_address', WALLET)
    walletLocal.setItem('invisible_wallet_public_key', mine)
    walletLocal.setItem('veil_signer_public_key', spending.publicKey())
  })
  const open = async () => {
    render(<ReceivePage />)
    await settle()
  }

  it('shows the contract address on testnet when this website set the wallet up, or will', async () => {
    for (const held of [pageSettings(mine), null]) {
      holds(held)
      await open()
      expect(copyRow()?.textContent).toContain(SHORT)
      cleanup()
    }
  })

  // Breaks: test money goes to a wallet that this website cannot move it out of.
  it.each(notShown.filter(([, held]) => held !== null))('does not show it on testnet when the wallet is %s, and says so', async (what, held, line) => {
    holds(what === 'not this passkey’s' ? pageSettings(newPasskey()) : held)
    await open()
    expect(copyRow()).toBeNull()
    expect(page()).toContain(line)
    expect(page()).not.toContain(SHORT)
  })

  it('shows it on mainnet once the wallet is set up for this website, and not while it is asking', async () => {
    mainnetHolds(websiteSettings(mine))
    let answer: () => void = () => {}
    const asked = new Promise<void>((resolve) => { answer = resolve })
    const ledger = ledgerWith(contractAt(WALLET, websiteSettings(mine)))
    reads.mockImplementation(async (...keys: Parameters<typeof ledger>) => {
      await asked
      return ledger(...keys)
    })
    await open()
    expect(copyRow()).toBeNull()
    expect(page()).toContain('Checking your wallet on Stellar…')
    expect(page()).not.toContain(SHORT)

    answer()
    await settle()
    expect(copyRow()?.textContent).toContain(SHORT)
  })

  it.each(notShown)('shows a line in its place on mainnet when the wallet is %s', async (_case, held, line) => {
    mainnetHolds(held)
    await open()
    expect(copyRow()).toBeNull()
    expect(page()).toContain(line)
    expect(page()).not.toContain(SHORT)
    // The spending address is the one to receive with, so it is there.
    expect(page()).toContain(spending.publicKey())
  })
})

describe('Wallet created', () => {
  const create = async () => {
    mockSpending = spending
    mockRegister = () => {
      walletLocal.setItem('invisible_wallet_address', WALLET)
      walletLocal.setItem('invisible_wallet_key_id', 'AQIDBAUGBwg')
      walletLocal.setItem('invisible_wallet_public_key', mine)
    }
    // Testnet asks the faucet for XLM.
    Object.assign(globalThis, { fetch: jest.fn(async () => ({ ok: true })) })
    render(<OnboardingPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Create wallet' }))
    await screen.findByRole('heading', { name: 'Wallet created' })
    await settle()
  }

  it('shows the contract address on testnet, as before', async () => {
    holds(null)
    await create()
    expect(page()).toContain('Your wallet address')
    expect(page()).toContain(WALLET)
  })

  // Breaks: a new person is moved on before they have read which address to receive with.
  it('moves on by itself on testnet, and waits for "Open wallet" on mainnet', async () => {
    const { push } = (jest.requireMock('next/navigation') as { useRouter: () => { push: jest.Mock } }).useRouter()
    const moment = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 1_300)))
    push.mockClear()
    await create()
    await moment()
    expect(push).toHaveBeenCalledWith('/dashboard')

    cleanup()
    push.mockClear()
    mainnetHolds(null)
    await create()
    await moment()
    expect(push).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Open wallet' }))
    expect(push).toHaveBeenCalledWith('/dashboard')
  })

  it('shows it on mainnet when the wallet is set up for this website', async () => {
    mainnetHolds(websiteSettings(mine))
    await create()
    expect(page()).toContain('Your wallet address')
    expect(page()).toContain(WALLET)
  })

  it.each(notShown)('shows the spending address on mainnet when the wallet is %s', async (_case, held, line) => {
    mainnetHolds(held)
    await create()
    expect(page()).toContain('Your spending address')
    expect(page()).toContain(spending.publicKey())
    expect(page()).toContain(line)
    expect(page()).not.toContain(WALLET)
  })
})
