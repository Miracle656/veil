/** A swap filled in from a link (app/swap), and when its query leaves the address. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Contract, Keypair, TransactionBuilder } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
const mockPasskey = jest.fn()
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: () => mockPasskey() }))
const mockQuote = jest.fn()
jest.mock('../../lib/soroswap', () => ({
  getSoroswapQuote: () => mockQuote(),
  buildSoroswapSwapXdr: async () => mockCall(),
}))
/** A call of a contract, as the router gives one. What is in it is lib/swapCheck.ts's to say (SwapSigned.test.tsx). */
const mockCall = () =>
  new TransactionBuilder(new Account(spending.publicKey(), '1'), { fee: '100', networkPassphrase: getNetwork().networkPassphrase })
    .addOperation(new Contract('C' + 'A'.repeat(51) + 'BSC4').call('swap')).setTimeout(60).build().toXDR()
const mockSend = jest.fn()
jest.mock('../../lib/sorobanTx', () => ({ signAndSubmitSorobanXdr: (sent: unknown) => mockSend(sent) }))
const horizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn(), strictSendPaths: jest.fn(), orderbook: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import SwapPage from '../../app/swap/page'
import { getNetwork, getUsdcIssuer } from '../../lib/network'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import { PasskeyCeremonyError } from '../../lib/passkeyOutcome'
import { walletSession } from '../../lib/walletStorage'

const LINK = '?from=XLM&to=USDC&amount=10'
const spending = Keypair.random()
const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: getUsdcIssuer(), balance: '1.0000000' }
const xlm = { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }
const account = { balances: [usdc, xlm], subentry_count: 1, num_sponsoring: 0, num_sponsored: 0 }

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', spending.secret())
  window.history.replaceState(null, '', `/swap${LINK}`)
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => account })) as unknown as typeof fetch
  mockPasskey.mockResolvedValue(undefined)
  mockQuote.mockResolvedValue({ ok: true, quote: { amountOut: '20000000', ttl: Date.now() + 60_000, protocols: ['soroswap'], priceImpact: 0 } })
  horizon.loadAccount.mockResolvedValue({
    ...account, accountId: () => spending.publicKey(), sequenceNumber: () => '1', incrementSequenceNumber: () => {},
  })
  horizon.strictSendPaths.mockReturnValue({
    call: async () => ({ records: [{ destination_amount: '2.0000000', destination_asset_type: 'credit_alphanum4', destination_asset_code: 'USDC', destination_asset_issuer: getUsdcIssuer(), path: [] }] }),
  })
})

const amount = () => (screen.getByLabelText('You pay') as HTMLInputElement).value
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
async function confirm() {
  render(<SwapPage />)
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 3_000 })
  expect(amount()).toBe('10')
  fireEvent.click(button(/^Review/))
  await act(async () => { fireEvent.click(button('Swap with your passkey')) })
}

// Breaks: it reads as failed, and the same swap is made twice.
async function isNotOfferedAgain(hash: string) {
  await screen.findByText('Sent, not confirmed yet')
  expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(hash)
  expect(screen.queryByRole('button', { name: /again|passkey|Review/ })).toBeNull()
}

// Breaks: loading the page again fills in a swap that was made, or that may have been.
it('is out of the address before it is sent, and stays out when it is not known what became of it', async () => {
  mockSend.mockImplementation(async ({ onSending }: { onSending?: (sent: { hash: string; validUntil: number | null }) => void }) => {
    expect(window.location.search).toBe('')
    onSending?.({ hash: 'ab'.repeat(32), validUntil: null })
    throw new UnconfirmedTransactionError('The network did not answer', 'ab'.repeat(32), null)
  })
  await confirm()
  await isNotOfferedAgain('ab'.repeat(32))
  expect(window.location.pathname + window.location.search).toBe('/swap')
})

it('is out of the address on Stellar’s own exchange too', async () => {
  mockQuote.mockResolvedValue({ ok: false, kind: 'unavailable', reason: 'No route.' })
  horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
  await confirm()
  await waitFor(() => expect(horizon.submitTransaction).toHaveBeenCalledTimes(1))
  await isNotOfferedAgain(horizon.submitTransaction.mock.calls[0][0].hash().toString('hex'))
  expect(window.location.search).toBe('')
})

// Breaks: a swap that was not made is lost with the next load of the page.
it.each([
  ['the passkey prompt is closed', () => mockPasskey.mockRejectedValue(new PasskeyCeremonyError('cancelled', 'Passkey cancelled.'))],
  ['it is refused before anything is sent', () => mockSend.mockRejectedValue(new Error('Simulation failed'))],
])('is in the address again when %s', async (_case, arrange) => {
  arrange()
  await confirm()
  await waitFor(() => expect(window.location.search).toBe(LINK))
})

// Breaks: the old error stays on the form and keeps "Review swap" off, with nothing to say why.
it('can be reviewed again, at a new price, after it was refused', async () => {
  mockQuote.mockResolvedValue({ ok: false, kind: 'unavailable', reason: 'No route.' })
  horizon.submitTransaction.mockRejectedValue({ response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_auth' } } } } })
  await confirm()
  await screen.findByText('Nothing was swapped: the key in this browser does not fit your account.')
  const asked = horizon.strictSendPaths.mock.calls.length
  fireEvent.click(button('Try again'))
  expect(screen.queryByText(/does not fit your account/)).toBeNull()
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 3_000 })
  expect(amount()).toBe('10')
  expect(horizon.strictSendPaths.mock.calls.length).toBe(asked + 1)
})

it.each([
  ['', 'Stellar’s own exchange'],
  ['Soroswap could not be reached.', 'Stellar’s own exchange. Soroswap could not be reached.'],
])('names Stellar’s own exchange as the route, and what is worth knowing of it: "%s"', async (reason, said) => {
  mockQuote.mockResolvedValue({ ok: false, kind: 'unavailable', reason })
  render(<SwapPage />)
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 3_000 })
  fireEvent.click(button(/^Review/))
  expect(await screen.findByText('Check it. You get about')).toBeTruthy()
  expect(screen.getByText(said)).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/SDEX|configured|build/)
})

it('is not measured against a market price on the test network, where what a coin costs is made up', async () => {
  mockQuote.mockResolvedValue({ ok: false, kind: 'unavailable', reason: '' })
  render(<SwapPage />)
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 3_000 })
  expect(document.getElementById('swap-error')).toBeNull()
  fireEvent.click(button(/^Review/))
  await screen.findByText('Check it. You get about')
  expect(document.body.textContent).not.toMatch(/market price/i)
  expect(horizon.orderbook).not.toHaveBeenCalled()
})
