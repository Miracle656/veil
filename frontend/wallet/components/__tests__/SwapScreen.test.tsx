/** A swap filled in from a link (app/swap), and when its query leaves the address. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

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
  buildSoroswapSwapXdr: async () => 'AAAA',
}))
const mockSend = jest.fn()
jest.mock('../../lib/sorobanTx', () => ({ signAndSubmitSorobanXdr: (sent: unknown) => mockSend(sent) }))
const horizon = { loadAccount: jest.fn(), submitTransaction: jest.fn(), strictSendPaths: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import SwapPage from '../../app/swap/page'
import { getUsdcIssuer } from '../../lib/network'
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

const amount = () => (screen.getByLabelText('Amount to pay') as HTMLInputElement).value
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
async function confirm() {
  render(<SwapPage />)
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 3_000 })
  expect(amount()).toBe('10')
  fireEvent.click(button(/^Review/))
  await act(async () => { fireEvent.click(button(/passkey|Confirm/)) })
}

// Breaks: loading the page again fills in a swap that was made, or that may have been.
it('is out of the address before it is sent, and stays out when it is not known what became of it', async () => {
  mockSend.mockImplementation(async ({ onSending }: { onSending?: () => void }) => {
    expect(window.location.search).toBe('')
    onSending?.()
    throw new Error('The network did not answer')
  })
  await confirm()
  await screen.findByText('The network did not answer')
  expect(window.location.pathname + window.location.search).toBe('/swap')
})

it('is out of the address on Stellar’s own exchange too', async () => {
  mockQuote.mockResolvedValue({ ok: false, kind: 'unavailable', reason: 'No route.' })
  horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
  await confirm()
  await screen.findByText('Network Error')
  expect(horizon.submitTransaction).toHaveBeenCalledTimes(1)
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
