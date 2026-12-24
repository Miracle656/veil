/**
 * The page of one asset (app/token): its rows say what Home's say. A payment to
 * oneself took nothing, and what came in to a deposit address has its name.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen, waitFor } from '@testing-library/react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

const mockAsset = { code: 'XLM', issuer: null as string | null }
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useParams: () => ({ code: mockAsset.code }),
  useSearchParams: () => new URLSearchParams(mockAsset.issuer ? { issuer: mockAsset.issuer } : {}),
}))
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('../../lib/fetchPrice', () => ({ ...jest.requireActual('../../lib/fetchPrice'), fetchPrice: async () => null }))
const mockSetup = { is: 'android-app' }
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getWalletSetup: async () => mockSetup.is }))
const mockUsdc = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const mockLedger = { rows: [] as object[], own: 0n, down: false }
jest.mock('@stellar/stellar-sdk', () => {
  const real = jest.requireActual('@stellar/stellar-sdk')
  class Server {
    async loadAccount() { return { balances: [{ asset_type: 'native', balance: '50.0000000' }, { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: mockUsdc, balance: '6.6000000' }] } }
    payments() { return { forAccount: () => ({ limit: () => ({ order: () => ({ call: async () => ({ records: mockLedger.rows }) }) }) }) } }
  }
  class Rpc {
    async simulateTransaction() { if (mockLedger.down) throw new Error('Failed to fetch'); return { result: { retval: real.nativeToScVal(mockLedger.own, { type: 'i128' }) }, transactionData: '' } }
  }
  return { ...real, Horizon: { ...real.Horizon, Server }, rpc: { ...real.rpc, Server: Rpc } }
})

import TokenPage from '../../app/token/[code]/page'
import { makeDepositAddress } from '../../lib/depositAddresses'
import { forgetDeposits } from '../../lib/depositsKept'
import { updateDeposits } from '../../lib/muxedDeposits'
import { walletSession } from '../../lib/walletStorage'
import { horizonAnswer, horizonPayment, newHorizon } from '../../lib/__tests__/fixtures/horizonPayments'

const spending = Keypair.random()
const ME = spending.publicKey()
const PAYER = Keypair.random().publicKey()
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1))
const text = () => document.body.textContent!.replace(/ /g, ' ')

beforeEach(async () => {
  forgetDeposits()
  localStorage.clear()
  sessionStorage.clear()
  mockSetup.is = 'android-app'
  Object.assign(mockAsset, { code: 'XLM', issuer: null })
  Object.assign(mockLedger, { rows: [], own: 0n, down: false })
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('veil_signer_secret', spending.secret())
})

it('has the name of the address, and takes nothing off for a payment to oneself', async () => {
  const names = ['Kemi', 'Bola'].map((name) => makeDepositAddress(WALLET, { name, fromLedger: 80, account: ME }))
  const [kemi, bola] = names.map((one) => { if (!one.ok) throw new Error(one.reason); return one.made })
  const horizon = newHorizon()
  horizon.payments = [
    horizonPayment({ to: ME, from: ME, id: kemi.id, amount: '2.0000000', ledger: 90 }),
    horizonPayment({ to: ME, from: PAYER, id: bola.id, amount: '7.0000000', ledger: 91 }),
    horizonPayment({ to: ME, from: PAYER, amount: '3.0000000', ledger: 92 }),
  ]
  global.fetch = jest.fn((url: string) => horizonAnswer(horizon, url)) as unknown as typeof fetch
  await updateDeposits(ME, [kemi, bola])
  mockLedger.rows = [...horizon.payments].reverse()
  await act(async () => { render(<TokenPage />) })
  const rows = await waitFor(() => { const all = [...document.querySelectorAll('.vw-listrow')].map((row) => row.textContent!); expect(all).toHaveLength(3); return all })
  expect(rows.find((row) => row.startsWith('Kemi'))).toMatch(/^KemiFrom yourself.*[^+-]2 XLM$/)
  expect(rows.find((row) => row.startsWith('Bola'))).toMatch(/^BolaFrom G.*\+7 XLM$/)
  expect(rows.find((row) => row.startsWith('Received'))).toMatch(/\+3 XLM$/)
  expect(rows.some((row) => row.startsWith('Sent'))).toBe(false)
})

it.each([
  ['android-app', 'Only the Veil app on your phone can move what is in your wallet’s own address.'],
  ['this-website', 'move it to your spending account on Home first.'],
])('says who can use what is in the wallet’s own address (%s)', async (setup, words) => {
  mockSetup.is = setup
  mockLedger.own = 250_000_000n
  await act(async () => { render(<TokenPage />) })
  await waitFor(() => expect(text()).toContain(words))
  expect(screen.queryByText(/contract address/i)).toBeNull()
})

describe('where it is', () => {
  const whole = () => document.querySelector('.vw-token-hero__balance')?.textContent
  const place = (name: string) => screen.queryByText(name)?.nextElementSibling?.textContent
  const usdc = () => Object.assign(mockAsset, { code: 'USDC', issuer: mockUsdc })

  // Breaks: Home says 7.6 USDC, this page says 6.6, and 1 USDC seems to be gone.
  it('counts an issued asset in both places, as Home does, and names them', async () => {
    usdc()
    mockLedger.own = 9_998_700n
    await act(async () => { render(<TokenPage />) })
    await waitFor(() => expect(whole()).toBe('7.5999USDC'))
    expect(place('Spending account')).toBe('6.6 USDC')
    expect(place('Your wallet’s own address')).toBe('0.99987 USDC')
    await waitFor(() => expect(text()).toContain('Only the Veil app on your phone can move'))
  })

  it('says nothing of the other place when an issued asset is in the spending account alone', async () => {
    usdc()
    await act(async () => { render(<TokenPage />) })
    await waitFor(() => expect(whole()).toBe('6.6USDC'))
    expect(screen.queryByText('Where it is')).toBeNull()
  })

  // Breaks: "0 XLM" for money that is there, when Stellar did not answer.
  it.each([['XLM', () => {}, '50 XLM'], ['USDC', usdc, '6.6 USDC']])('does not say nothing of %s when that could not be read', async (_, arrange, spent) => {
    arrange()
    mockLedger.down = true
    await act(async () => { render(<TokenPage />) })
    await waitFor(() => expect(place('Your wallet’s own address')).toBe('Could not be read just now'))
    expect(place('Spending account')).toBe(spent)
  })
})
