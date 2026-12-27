/**
 * The page of one asset (app/token): its rows say what Home's say. A payment to
 * oneself took nothing, and what came in to a deposit address has its name.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
import { byWayOfAnotherCoin, swapAndFriend, swapWithQuarter, swapWithTenth, USDC, type Told } from '../../lib/__tests__/fixtures/exchange'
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

describe('what Stellar’s own exchange did', () => {
  const issuer = Keypair.random().publicKey()
  const people = { me: ME, exchange: Keypair.random().publicKey(), friend: PAYER, other: Keypair.random().publicKey(), issuer }
  const usdc = { code: 'USDC', issuer: USDC.split(':')[1] }
  // jsdom has no showModal.
  beforeAll(() => { HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') } })
  /** The rows of the page of `coin`: what it is, and how much of it. */
  const rowsOf = async (coin: typeof mockAsset, { operations }: Pick<Told, 'operations'>) => {
    Object.assign(mockAsset, coin)
    mockLedger.rows = [...operations].reverse()
    await act(async () => { render(<TokenPage />) })
    await waitFor(() => expect(document.querySelector('.vw-listrow .text-fg, .vw-listrow .text-up')).not.toBeNull())
    return [...document.querySelectorAll('.vw-listrow')].map((row) => [/^(Swapped|Sent|Received)/.exec(row.textContent!)?.[0], row.lastElementChild!.textContent!.replace(/ /g, ' ')])
  }

  // Breaks: the exchange's fee is a payment to a stranger here, and the swap took less than it did.
  it('is one row with all that was given, and the fee is in what opens', async () => {
    expect(await rowsOf({ code: 'XLM', issuer: null }, swapWithTenth(people))).toEqual([['Swapped', '-152,277.8529544 XLM']])
    await act(async () => { fireEvent.click(document.querySelector('.vw-listrow')!) })
    expect(screen.getByText('Exchange fee').nextElementSibling!.textContent).toBe('152.2778529 XLM, in what you gave')
  })

  it('is one row with what came for it', async () => {
    expect(await rowsOf(usdc, swapWithTenth(people))).toEqual([['Swapped', '+16,756.9687175 USDC']])
  })

  it('leaves a payment to a friend in the same transaction where it is', async () => {
    expect(await rowsOf(usdc, swapAndFriend(people))).toEqual([['Sent', '-5 USDC'], ['Swapped', '-9.3735629 USDC']])
    cleanup()
    // Also a small one, before the swap: the fee is behind it.
    const [swap, fee] = swapWithQuarter(people).operations
    expect(await rowsOf(usdc, { operations: [{ ...fee, id: 'friend', to: PAYER, amount: '0.0100000' }, swap, fee] })).toEqual([['Swapped', '-9.3735629 USDC'], ['Sent', '-0.01 USDC']])
  })

  // Breaks: money that somebody sent as a fixed sum is not on the page of the coin at all.
  it.each(['path_payment_strict_send', 'path_payment_strict_receive'])('is money to or from somebody else when they are at the other end (%s)', async (kind) => {
    expect(await rowsOf({ code: 'USDZ', issuer }, byWayOfAnotherCoin({ ...people, from: PAYER, to: ME }, 66_000_400, kind))).toEqual([['Received', '+24.6443494 USDZ']])
    cleanup()
    const [paid] = byWayOfAnotherCoin({ ...people, from: ME, to: PAYER }, 66_000_400, kind).operations
    expect(await rowsOf({ code: 'EURZ', issuer }, { operations: [{ ...paid, to_muxed: 'M-SHOP' }] })).toEqual([['Sent', '-22.82 EURZ']])
    expect(text()).toContain('M-SHOP')
  })

  it('is left out when the answer ends in the middle of it', async () => {
    const others = Array.from({ length: 49 }, (_, i) => ({ ...horizonPayment({ to: ME, from: PAYER, amount: '3.0000000', ledger: i + 1 }), transaction_hash: `hash-${i}` }))
    const rows = await rowsOf({ code: 'XLM', issuer: null }, { operations: [swapWithTenth(people, 65_900_000).operations[1], ...others] as Told['operations'] })
    expect(rows).toHaveLength(49)
    expect(rows.every(([what]) => what === 'Received')).toBe(true)
  })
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
