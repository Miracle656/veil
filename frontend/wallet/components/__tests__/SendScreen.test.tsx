/** The Send screen (app/send), with a stand-in for Stellar and for Veil's fee. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair, type Operation, type Transaction } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: jest.fn() }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))
const horizon = { loadAccount: jest.fn(), submitTransaction: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import SendPage from '../../app/send/page'
import { USDC_TESTNET_ISSUER } from '../../lib/assets'
import { fetchPlatformFee, type PlatformFee } from '../../lib/platformFee'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const askFee = fetchPlatformFee as jest.MockedFunction<typeof fetchPlatformFee>
const spending = Keypair.random()
const SHOP = Keypair.random().publicKey()
const VEIL = Keypair.random().publicKey()

const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_TESTNET_ISSUER, balance: '100.0000000' }
const xlm = { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/send')
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', spending.secret())
  // A wallet recovered from its phrase signs without a passkey prompt.
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  askFee.mockReset().mockResolvedValue(null)
  let sequence = 1n
  horizon.loadAccount.mockReset().mockImplementation(async () => ({
    balances: [usdc, xlm],
    subentry_count: 1,
    num_sponsoring: 0,
    num_sponsored: 0,
    accountId: () => spending.publicKey(),
    sequenceNumber: () => String(sequence),
    incrementSequenceNumber: () => { sequence += 1n },
  }))
  horizon.submitTransaction.mockReset().mockResolvedValue({ hash: 'ab'.repeat(32) })
})

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const heading = (name: string) => screen.findByRole('heading', { name })

/** What was signed and sent to Stellar, as "12.5 USDC to G…". */
const paid = () => {
  expect(horizon.submitTransaction).toHaveBeenCalledTimes(1)
  const tx = horizon.submitTransaction.mock.calls[0][0] as Transaction
  return (tx.operations as Operation.Payment[]).map((o) => [Number(o.amount), o.asset.getCode(), o.destination])
}

async function openSend(query = '') {
  window.history.replaceState(null, '', `/send${query}`)
  render(<SendPage />)
  await screen.findByText(/available/)
}
async function fill(amount = '12.5') {
  type(/^To$/, SHOP)
  type(/^Amount in/, amount)
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
}

describe('Send', () => {
  it('shows Veil’s fee before anything is signed, and takes exactly that', async () => {
    let answer: (fee: PlatformFee | null) => void = () => {}
    askFee.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    await openSend()
    await fill()
    fireEvent.click(button(/^Review/))
    await heading('Check it, then sign')

    // Not known yet, so it cannot be agreed to yet.
    expect(button('Confirm & sign').disabled).toBe(true)
    await act(async () => answer({ amount: '0.0625', assetCode: 'USDC', assetIssuer: USDC_TESTNET_ISSUER, destination: VEIL }))
    expect(screen.getByText('Veil\'s fee').nextElementSibling?.textContent).toBe('0.0625 USDC')

    fireEvent.click(button('Confirm & sign'))
    await heading('Sent')
    expect(paid()).toEqual([[12.5, 'USDC', SHOP], [0.0625, 'USDC', VEIL]])
    expect(askFee).toHaveBeenCalledTimes(1)
  })

  it('says nothing of a fee when there is none', async () => {
    await openSend()
    await fill()
    fireEvent.click(button(/^Review/))
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    expect(screen.queryByText('Veil\'s fee')).toBeNull()

    fireEvent.click(button('Confirm & sign'))
    await heading('Sent')
    expect(paid()).toEqual([[12.5, 'USDC', SHOP]])
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain('ab'.repeat(32))
  })

  it('goes to the check with Enter, once there is something to check', async () => {
    await openSend()
    const form = screen.getByLabelText(/^Amount in/).closest('form')!
    fireEvent.submit(form)
    expect(screen.queryByRole('heading', { name: 'Check it, then sign' })).toBeNull()

    await fill()
    fireEvent.submit(form)
    await heading('Check it, then sign')
  })

  it('warns about more than can be sent, XLM’s locked part included', async () => {
    await openSend('?asset=XLM')
    fireEvent.click(button(/^Pay with/))
    fireEvent.click(screen.getByRole('option', { name: /Stellar Lumens/ }))
    expect(screen.getByText(/stays behind for the network/).textContent).toContain('1.5 XLM')

    type(/^Amount in XLM/, '49')
    expect(screen.getByRole('alert').textContent).toBe('That is more than you can send.')
    type(/^Amount in XLM/, '48')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps a cash-out in the asset it is priced in', async () => {
    await openSend(`?asset=USDC&issuer=${USDC_TESTNET_ISSUER}&lock=asset&to=${SHOP}&amount=20`)
    await screen.findByText('This cash-out is priced in USDC and can only be paid in USDC.')
    expect(screen.queryByRole('button', { name: /^Pay with/ })).toBeNull()
    expect((screen.getByLabelText(/^To$/) as HTMLInputElement).value).toBe(SHOP)
  })

  it('fills in nothing from a request for an asset it does not know', async () => {
    await openSend(`?asset=USDC&issuer=${SHOP}&to=${SHOP}&amount=20`)
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Payment request refused\. /)
    expect((screen.getByLabelText(/^To$/) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(/^Amount in/) as HTMLInputElement).value).toBe('')
  })

  it('goes back to the filled form when the passkey prompt is closed', async () => {
    walletLocal.setItem('invisible_wallet_key_id', btoa('a passkey'))
    const closed = Object.assign(new Error('closed'), { name: 'NotAllowedError' })
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: jest.fn().mockRejectedValue(closed) } })
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: (a: Uint8Array) => a } })
    await openSend()
    await fill()
    fireEvent.click(button(/^Review/))
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    fireEvent.click(button('Confirm & sign'))

    await waitFor(() => expect(screen.getByLabelText(/^Amount in/)).toBeTruthy())
    expect((screen.getByLabelText(/^Amount in/) as HTMLInputElement).value).toBe('12.5')
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
  })

  it('says why a payment failed, and leads back to it', async () => {
    horizon.submitTransaction.mockRejectedValue({
      response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } },
    })
    await openSend()
    await fill()
    fireEvent.click(button(/^Review/))
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    fireEvent.click(button('Confirm & sign'))

    await heading('The payment failed')
    expect(screen.getByText(/enough of that asset/)).toBeTruthy()
    fireEvent.click(button('Try again'))
    expect((screen.getByLabelText(/^To$/) as HTMLInputElement).value).toBe(SHOP)
  })
})
