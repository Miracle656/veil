/** The Send screen (app/send), with a stand-in for Stellar and for Veil's fee. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Keypair, xdr, type Operation, type Transaction } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: jest.fn() }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))
const horizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn() }
/** What a payment to a contract address goes through instead. */
const soroban = { getAccount: jest.fn(), simulateTransaction: jest.fn(), sendTransaction: jest.fn(), getTransaction: jest.fn() }
// The simulations here name no fee. lib/__tests__/testnetFees.test.ts tries the real one.
jest.mock('@veil/testnet-fees', () => ({
  assembleCall: (tx: unknown, sim: unknown) => jest.requireMock('@stellar/stellar-sdk').rpc.assembleTransaction(tx, sim).build(),
  signCall: (tx: { sign: (key: unknown) => void }, key: unknown) => (tx.sign(key), tx),
  tooDearMessage: () => null,
  isTestnet: () => true,
  roomFor: () => 100_000_000,
}))
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return {
    ...actual,
    Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) },
    rpc: { ...actual.rpc, Server: jest.fn(() => soroban), assembleTransaction: (tx: unknown) => ({ build: () => tx }) },
  }
})

const mockNote = jest.fn()
jest.mock('../../lib/nairaOrders', () => ({ noteCashOutPaid: (...paid: unknown[]) => mockNote(...paid) }))

import SendPage from '../../app/send/page'
import { USDC_TESTNET_ISSUER } from '../../lib/assets'
import { forgetHome, homeOf, updateHome } from '../../lib/homeSnapshot'
import { settlePaid } from '../../lib/depositsPaid'
import { fetchPlatformFee, type PlatformFee } from '../../lib/platformFee'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const askFee = fetchPlatformFee as jest.MockedFunction<typeof fetchPlatformFee>
const spending = Keypair.random()
const SHOP = Keypair.random().publicKey()
const VEIL = Keypair.random().publicKey()

const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_TESTNET_ISSUER, balance: '100.0000000' }
const xlm = { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }

beforeEach(() => {
  mockNote.mockClear()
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

describe('Send, when the balances cannot be read', () => {
  const WALLET = 'C' + 'A'.repeat(55)
  const picker = () => screen.getByRole('button', { name: /^Pay with/ })
  const said = (name: RegExp) => screen.findByText(name)
  /** What Home read when it was last open. */
  const homeRead = (spendingAccount = spending.publicKey()) => {
    homeOf(WALLET)
    updateHome(WALLET, { spending: spendingAccount, spendingXlm: 20, spendingAssets: [{ code: 'USDC', issuer: USDC_TESTNET_ISSUER, balance: '5.6006055' }] })
  }
  beforeEach(() => {
    forgetHome()
    horizon.loadAccount.mockRejectedValue(Object.assign(new Error('Too Many Requests'), { response: { status: 429 } }))
  })
  afterEach(() => jest.useRealTimers())

  // Breaks: somebody with 5.60 USDC is shown XLM alone, at 0, as if it were all they had.
  it('keeps what Home last read on offer, USDC first, and says that it is from the last time', async () => {
    homeRead()
    render(<SendPage />)
    await said(/^Veil could not read your balances just now, so these are from the last time\./)
    expect(picker().textContent).toContain('USDC')
    expect(screen.getByText('5.6006 USDC available')).not.toBeNull()
    fireEvent.click(picker())
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('USDC'), expect.stringContaining('XLM')])
  })

  it('says it cannot tell when nothing was read before, and claims no balance', async () => {
    render(<SendPage />)
    await said(/^Veil could not read your balances just now, so it cannot say what you can send\./)
    expect(screen.queryByText(/available/)).toBeNull()
    expect(document.body.textContent).not.toMatch(/0 XLM/)
  })

  it('does not take what Home read of another spending account for this one', async () => {
    homeRead(Keypair.random().publicKey())
    render(<SendPage />)
    await said(/so it cannot say what you can send\./)
    expect(document.body.textContent).not.toContain('5.6006')
  })

  it('reads again when asked, and by itself after a few seconds, and then says nothing more of it', async () => {
    const answers = async () => ({ balances: [usdc, xlm], subentry_count: 1, num_sponsoring: 0, num_sponsored: 0 })
    const first = render(<SendPage />)
    await said(/could not read your balances/)
    horizon.loadAccount.mockImplementation(answers)
    fireEvent.click(button('Try again'))
    await screen.findByText('100 USDC available')
    expect(screen.queryByText(/could not read/)).toBeNull()
    first.unmount()

    horizon.loadAccount.mockRejectedValueOnce(new Error('Network Error'))
    render(<SendPage />)
    await said(/could not read your balances/)
    await waitFor(() => expect(screen.queryByText('100 USDC available')).not.toBeNull(), { timeout: 4_500 })
    expect(screen.queryByText(/could not read/)).toBeNull()
  })

  it('takes an account that is not on Stellar yet for an empty one', async () => {
    horizon.loadAccount.mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } }))
    render(<SendPage />)
    await screen.findByText('0 XLM available')
    expect(screen.queryByText(/could not read/)).toBeNull()
  })
})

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
    // A cash-out that this address belongs to knows its payment.
    expect(mockNote).toHaveBeenCalledWith(SHOP, 'ab'.repeat(32))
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

describe('a payment filled in from a link', () => {
  beforeEach(() => Object.values(soroban).forEach((ask) => ask.mockReset()))
  const request = (to = SHOP) => `?to=${to}&amount=5${to.startsWith('C') ? '' : '&memo=order+7'}`
  const confirm = async (query: string) => {
    await openSend(query)
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
    fireEvent.click(button(/^Review/))
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    fireEvent.click(button('Confirm & sign'))
  }
  const amount = () => (screen.getByLabelText(/^Amount in/) as HTMLInputElement).value

  // Breaks: loading the page again fills in a payment that was made, or that may have been.
  it('is out of the address before it is sent, and stays out when Stellar does not say what became of it', async () => {
    const addressWhenSent: string[] = []
    horizon.submitTransaction.mockImplementation(async () => {
      addressWhenSent.push(window.location.search)
      throw new Error('Network Error')
    })
    await confirm(request())
    await heading('Sent, not confirmed yet')
    expect(addressWhenSent).toEqual([''])
    expect(window.location.pathname + window.location.search).toBe('/send')
    // Breaks: it is offered again on this screen, and paid twice.
    expect(screen.queryByRole('button', { name: /again|Confirm|Review/ })).toBeNull()
    const sent = horizon.submitTransaction.mock.calls[0][0] as Transaction
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(sent.hash().toString('hex'))
  })

  it('is kept when the page is closed, and that address is not paid again before it is known what became of it', async () => {
    horizon.submitTransaction.mockRejectedValueOnce(new Error('Network Error'))
    await confirm(request())
    await heading('Sent, not confirmed yet')
    const hash = (horizon.submitTransaction.mock.calls[0][0] as Transaction).hash().toString('hex')
    cleanup()

    await openSend(request())
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
    fireEvent.click(button(/^Review/))
    await screen.findByText(/^You sent 5 USDC to this address a moment ago, and it is not confirmed yet/)
    expect(button('Confirm & sign').disabled).toBe(true)

    expect(mockNote).not.toHaveBeenCalled()
    act(() => settlePaid(hash, 'landed'))
    expect(mockNote).toHaveBeenCalledWith(SHOP, hash)
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    fireEvent.click(button('Confirm & sign'))
    await heading('Sent')
    expect(horizon.submitTransaction).toHaveBeenCalledTimes(2)
  })

  it('is still on the screen, to try again, when Stellar refused it', async () => {
    horizon.submitTransaction.mockRejectedValue({ response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } } })
    await confirm(request())
    await heading('The payment failed')
    fireEvent.click(button('Try again'))
    expect(amount()).toBe('5')
  })

  // Breaks: Stellar refuses the payment after it was signed, with a raw error.
  it('takes no memo for a contract address, and says so before anything is signed', async () => {
    await openSend(`${request('CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5')}&memo=hello`)
    expect((await screen.findByRole('alert')).textContent).toMatch(/contract address .* cannot carry a memo/)
    expect(button(/^Review/).disabled).toBe(true)
    type(/^Memo/, '')
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
  })

  // Breaks: the screen asks for a passkey that was given, for minutes after the money has left.
  it('says that it is being sent, with its link, and stops waiting when a contract address gets no answer', async () => {
    soroban.getAccount.mockResolvedValue(new Account(spending.publicKey(), '1'))
    soroban.simulateTransaction.mockResolvedValue({})
    soroban.sendTransaction.mockReturnValue(new Promise(() => {}))
    jest.useFakeTimers({ advanceTimers: true })
    try {
      await confirm(request('CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'))
      await heading('Sending')
      const hash = soroban.sendTransaction.mock.calls[0][0].hash().toString('hex')
      expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(hash)
      await act(async () => { await jest.advanceTimersByTimeAsync(31_000) })
      await heading('Sent, not confirmed yet')
      expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(hash)
    } finally {
      jest.useRealTimers()
    }
  })

  it('says in words why a payment to a contract address was refused', async () => {
    soroban.getAccount.mockResolvedValue(new Account(spending.publicKey(), '1'))
    soroban.simulateTransaction.mockResolvedValue({})
    const errorResult = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult.txBadAuth(), ext: new xdr.TransactionResultExt(0),
    })
    soroban.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: 'ab'.repeat(32), errorResult })
    await confirm(request('CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'))
    await heading('The payment failed')
    expect(screen.getByText('Nothing was sent. This transaction was not signed by a key the account accepts.')).toBeTruthy()
  })

  // Breaks: one look that failed turns a payment that went through into one that failed.
  it('looks again when a look at a payment to a contract address fails', async () => {
    soroban.getAccount.mockResolvedValue(new Account(spending.publicKey(), '1'))
    soroban.simulateTransaction.mockResolvedValue({})
    soroban.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'ab'.repeat(32) })
    soroban.getTransaction.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({ status: 'SUCCESS' })
    await confirm(request('CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sent' })).not.toBeNull(), { timeout: 3_000 })
    expect(soroban.getTransaction).toHaveBeenCalledTimes(2)
  })

  // Breaks: a payment that never reached the ledger is shown as sent.
  it.each(['PENDING', 'TRY_AGAIN_LATER', 'DUPLICATE'])('is not called sent when a contract address never gets it: %s', async (status) => {
    soroban.getAccount.mockResolvedValue(new Account(spending.publicKey(), '1'))
    soroban.simulateTransaction.mockResolvedValue({})
    soroban.sendTransaction.mockResolvedValue({ status, hash: 'ab'.repeat(32) })
    soroban.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' })
    jest.useFakeTimers({ advanceTimers: true })
    try {
      await confirm(request('CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'))
      await waitFor(() => expect(soroban.getTransaction).toHaveBeenCalled())
      await act(async () => { await jest.advanceTimersByTimeAsync(110_000) })
      await heading('Sent, not confirmed yet')
      expect(screen.queryByRole('heading', { name: 'Sent' })).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })

  // Breaks: a payment that went through is called failed when a second provider refuses it, and is paid again.
  it('is sent when it is refused for a used sequence number but is on the ledger', async () => {
    soroban.getAccount.mockResolvedValue(new Account(spending.publicKey(), '1'))
    soroban.simulateTransaction.mockResolvedValue({})
    const errorResult = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString('0'), result: xdr.TransactionResultResult.txBadSeq(), ext: new xdr.TransactionResultExt(0),
    })
    soroban.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: 'ab'.repeat(32), errorResult })
    soroban.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    await confirm(request('CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'))
    await heading('Sent')
  })

  it('is out of the address once a contract address may have been paid too', async () => {
    soroban.getAccount.mockResolvedValue(new Account(spending.publicKey(), '1'))
    soroban.simulateTransaction.mockResolvedValue({})
    soroban.sendTransaction.mockRejectedValue(new Error('Network Error'))
    await confirm(request('CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'))
    await heading('Sent, not confirmed yet')
    expect(soroban.sendTransaction).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('')
  })

  // Breaks: a payment that was not made is lost with the next load of the page.
  it('is in the address again when the passkey prompt is closed', async () => {
    walletLocal.setItem('invisible_wallet_key_id', btoa('a passkey'))
    const closed = Object.assign(new Error('closed'), { name: 'NotAllowedError' })
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: jest.fn().mockRejectedValue(closed) } })
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: (a: Uint8Array) => a } })
    await confirm(request())
    await waitFor(() => expect(screen.getByLabelText(/^Amount in/)).toBeTruthy())
    expect(amount()).toBe('5')
    await waitFor(() => expect(window.location.search).toBe(request()))
  })

  it('is in the address again when it was refused before anything was sent', async () => {
    await openSend(request())
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
    fireEvent.click(button(/^Review/))
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    horizon.loadAccount.mockRejectedValue(new Error('Network Error'))
    fireEvent.click(button('Confirm & sign'))
    await heading('The payment failed')
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
    await waitFor(() => expect(window.location.search).toBe(request()))
  })
})
