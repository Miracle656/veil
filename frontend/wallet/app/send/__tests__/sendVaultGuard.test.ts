import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

const mockLoadAccount = jest.fn()
const mockSubmitTransaction = jest.fn()
const mockFetchVaultDetails = jest.fn()
const mockFetchLatestLedgerTimestamp = jest.fn()

const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn() }

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
}))

jest.mock('@/hooks/useInactivityLock', () => ({ useInactivityLock: jest.fn() }))
jest.mock('@/lib/activityFeed', () => ({ useActivityFeed: () => [] }))
jest.mock('@/lib/fees', () => ({ inclusionFee: () => '100' }))
jest.mock('@/lib/federation', () => ({ resolveFederation: jest.fn() }))
jest.mock('@/lib/platformFee', () => ({ fetchPlatformFee: jest.fn().mockResolvedValue(null) }))
jest.mock('@/lib/fetchPrice', () => ({ fetchPrices: jest.fn().mockResolvedValue({}) }))
jest.mock('@/lib/currency', () => ({
  formatFiat: () => '$0.00',
  hydrateCurrency: jest.fn(),
  useCurrency: () => ({ code: 'USD', rate: 1 }),
}))
jest.mock('@/lib/privacy/config', () => ({ isPrivacyEnabled: () => false }))
jest.mock('@/lib/connect', () => ({ getConnectApp: () => null, referenceMemo: () => null }))
jest.mock('@/lib/connectWindow', () => ({
  ALLOW_DEMO_APP: false,
  answer: jest.fn(),
  clearPending: jest.fn(),
  readPending: () => null,
}))
jest.mock('@/lib/contractAssets', () => ({
  readContractAssetBalances: jest.fn().mockResolvedValue([]),
}))
jest.mock('@/lib/moveFromWallet', () => ({
  movableWalletAssets: () => [],
  walletBalanceToOffer: () => null,
}))
jest.mock('@/lib/moveToSpending', () => ({ moveAssetToSpending: jest.fn() }))
jest.mock('@/lib/platformLimitation', () => ({
  FIRST_SPEND_LIMITATION_MESSAGE: '',
  isFirstSpend: jest.fn().mockResolvedValue(false),
  markFirstSpendCompleted: jest.fn(),
}))
jest.mock('@/components/ui/primitives', () => ({
  Nav: () => null,
  PageHeader: () => null,
}))
jest.mock('@/components/ContactPicker', () => ({ ContactPicker: () => null }))
jest.mock('@/components/QrScanner', () => ({ QrScanner: () => null }))
jest.mock('@/lib/txState', () => ({ beginTx: jest.fn(), endTx: jest.fn() }))
jest.mock('@/lib/vault', () => ({
  fetchVaultDetails: (...args: unknown[]) => mockFetchVaultDetails(...args),
  fetchLatestLedgerTimestamp: (...args: unknown[]) => mockFetchLatestLedgerTimestamp(...args),
  VAULT_STORAGE_KEY: 'veil_vault_contract',
}))

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual<typeof import('@stellar/stellar-sdk')>('@stellar/stellar-sdk')
  return {
    ...actual,
    Horizon: {
      ...actual.Horizon,
      Server: class {
        loadAccount = (...args: unknown[]) => mockLoadAccount(...args)
        submitTransaction = (...args: unknown[]) => mockSubmitTransaction(...args)
      },
    },
  }
})

import React, { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Asset, Keypair } from '@stellar/stellar-sdk'
import SendPage from '../page'
import { getNetwork } from '@/lib/network'
import { walletLocal, walletSession } from '@/lib/walletStorage'

const OWNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9))
const NATIVE_ID = Asset.native().contractId(getNetwork().networkPassphrase)
const RECIPIENT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

let container: HTMLDivElement
let root: Root

function setInputValue(selector: string, value: string): void {
  const input = container.querySelector<HTMLInputElement>(selector)
  if (!input) throw new Error(`Missing input for ${selector}`)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('Missing HTMLInputElement value setter')
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function waitForLoaded(waitForVault = false): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
    })
    const hasXlm = container.textContent?.includes('available')
    const hasVault = !waitForVault || container.textContent?.includes('locked in your vault')
    if (hasXlm && hasVault) return
  }
  throw new Error(`SendPage did not finish loading: ${container.textContent}`)
}

function reviewButton(): HTMLButtonElement {
  const btn = [...container.querySelectorAll('button')]
    .find((candidate) => candidate.textContent?.includes('Review & sign'))
  if (!btn) throw new Error('Review & sign button not found')
  return btn
}

beforeEach(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', OWNER.publicKey())
  walletSession.setItem('veil_signer_secret', OWNER.secret())
  walletLocal.setItem('veil_signer_public_key', OWNER.publicKey())
  mockLoadAccount.mockReset().mockResolvedValue({
    account_id: OWNER.publicKey(),
    subentry_count: 0,
    balances: [{ asset_type: 'native', balance: '100.0000000' }],
  })
  mockSubmitTransaction.mockReset()
  mockFetchVaultDetails.mockReset()
  mockFetchLatestLedgerTimestamp.mockReset().mockResolvedValue(1_800_000_000)

  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
  sessionStorage.clear()
})

describe('SendPage vault guard', () => {
  it('keeps Review & sign enabled for oversized amounts when no vault funds are locked', async () => {
    act(() => {
      root.render(createElement(SendPage))
    })
    await waitForLoaded()

    setInputValue('#send-recipient', RECIPIENT)
    setInputValue('#send-amount', '1000000')
    await waitForLoaded()

    expect(reviewButton().disabled).toBe(false)
    expect(container.textContent).toContain('available to send from this wallet')
  }, 15_000)

  it('disables Review & sign and explains why when attempting to spend locked vault funds', async () => {
    localStorage.setItem('veil_vault_contract', 'CVAULT')
    mockFetchVaultDetails.mockResolvedValue({
      contractId: 'CVAULT',
      config: { owner: OWNER.publicKey(), token: NATIVE_ID, delaySeconds: 86_400 },
      balanceStroops: 50_000_000n,
      balanceXlm: '5',
      reservedStroops: 50_000_000n,
      reservedXlm: '5',
      availableStroops: 0n,
      availableXlm: '0',
      withdrawals: [{
        id: 1,
        to: OWNER.publicKey(),
        amountStroops: 50_000_000n,
        amountXlm: '5',
        queuedAt: 1_799_950_000,
        unlockAt: 1_800_036_400,
        cancelled: false,
        executed: false,
      }],
    })

    act(() => {
      root.render(createElement(SendPage))
    })
    await waitForLoaded(true)

    setInputValue('#send-recipient', RECIPIENT)
    setInputValue('#send-amount', '100')
    await waitForLoaded(true)

    expect(reviewButton().disabled).toBe(true)
    expect(container.textContent).toContain('5 XLM is locked in your vault and is not included in Send')
  }, 15_000)
})
