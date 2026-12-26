/** Withdraw, Bulk payout, Pay per use and Bills: a payment that may have been made is not called failed, nor offered again. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: async () => {} }))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
const mockAnchorStatus = jest.fn()
jest.mock('../../lib/sep24', () => ({
  ...jest.requireActual('../../lib/sep24'),
  discoverAnchorInfo: async () => ({ transferServerUrl: 'https://anchor.example', webAuthEndpoint: '', networkPassphrase: '', homeDomain: '' }),
  getSep10Jwt: async () => 'jwt',
  initiateWithdraw: async () => ({ id: 'w1', url: 'about:blank' }),
  getTransactionStatus: () => mockAnchorStatus(),
}))
const mockPayAndFetch = jest.fn()
const mockOffer = { amount: '100000', payTo: 'G-SHOP', asset: 'C-USDC', maxTimeoutSeconds: 60 }
jest.mock('../../lib/payPerUse', () => ({
  ...jest.requireActual('../../lib/payPerUse'),
  spendingUnits: async () => 1_000_000n,
  checkPrice: async () => ({ kind: 'priced', offer: mockOffer, description: null }),
  payAndFetch: () => mockPayAndFetch(),
}))
const mockPayBill = jest.fn()
const mockBillStatus = jest.fn()
jest.mock('../../lib/ngn', () => ({
  ...jest.requireActual('../../lib/ngn'),
  isNairaNetwork: () => true,
  isNairaVerified: () => true,
  getCustomerRef: () => 'customer-1',
  getOnrampRate: async () => 1_000,
  payBill: () => mockPayBill(),
  getBillStatus: () => mockBillStatus(),
}))
const horizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn() }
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

import BillsPage from '../../app/bills/page'
import { USDC_TESTNET_ISSUER } from '../../lib/assets'
import BulkPayoutPage from '../../app/bulk-payout/page'
import PayPerUsePage from '../../app/pay-per-use/page'
import WithdrawPage from '../../app/withdraw/page'
import { useRouter } from 'next/navigation'
import { keepPayout, readPayout } from '../../lib/bulkPayoutRecord'
import { getBillOrders, saveBillOrder } from '../../lib/billOrders'
import { getNetworkName } from '../../lib/network'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import { keepTrade, sentTrade } from '../../lib/unconfirmed'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const spending = Keypair.random()
const PAYEE = Keypair.random().publicKey()
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = async (name: string | RegExp) => {
  await waitFor(() => expect(button(name).disabled).toBe(false))
  await act(async () => { fireEvent.click(button(name)) })
}
const sentHash = () => horizon.submitTransaction.mock.calls[0][0].hash().toString('hex')

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', spending.secret())
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  horizon.loadAccount.mockImplementation(async () => Object.assign(new Account(spending.publicKey(), '1'), {
    balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }],
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  }))
  horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
  soroban.getAccount.mockImplementation(async () => new Account(spending.publicKey(), '1'))
  soroban.simulateTransaction.mockResolvedValue({})
  soroban.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'ab'.repeat(32) })
  soroban.getTransaction.mockReset().mockResolvedValue({ status: 'NOT_FOUND' })
  jest.useFakeTimers({ advanceTimers: true })
})
afterEach(() => {
  cleanup()
  jest.useRealTimers()
})

describe('Withdraw', () => {
  const pay = async () => {
    mockAnchorStatus.mockResolvedValue({ id: 'w1', status: 'pending_user_transfer_start', withdraw_anchor_account: PAYEE, withdraw_memo: '7', withdraw_memo_type: 'id', amount_in: '5' })
    render(<WithdrawPage />)
    await screen.findByRole('option', { name: /50\.0000 available/ })
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '5' } })
    fireEvent.change(screen.getByPlaceholderText('testanchor.stellar.org'), { target: { value: 'anchor.example' } })
    await press('Continue')
    await act(async () => { await jest.advanceTimersByTimeAsync(4_100) })
    await press('Approve & send')
  }

  // Breaks: "Try again" starts a new withdrawal, and pays it, while the first may have been paid.
  it('waits for the anchor when the network did not answer, and links the payment', async () => {
    await pay()
    await screen.findByText('Payment sent, not confirmed yet')
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(sentHash())
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    mockAnchorStatus.mockResolvedValue({ id: 'w1', status: 'completed' })
    await act(async () => { await jest.advanceTimersByTimeAsync(4_100) })
    await screen.findByText('Withdrawal complete')
  })

  // Breaks: a finished withdrawal goes back to "not confirmed yet", and stays there.
  it('stays complete when the anchor says so before Stellar answers', async () => {
    let giveUp: (err: Error) => void = () => {}
    horizon.submitTransaction.mockReturnValue(new Promise((_, reject) => { giveUp = reject }))
    await pay()
    mockAnchorStatus.mockResolvedValue({ id: 'w1', status: 'completed' })
    await act(async () => { await jest.advanceTimersByTimeAsync(4_100) })
    await screen.findByText('Withdrawal complete')
    await act(async () => { giveUp(new Error('Network Error')) })
    expect(screen.getByText('Withdrawal complete')).toBeTruthy()
  })

  // Breaks: the payment is gone from the screen, and a second withdrawal is paid.
  it.each([['after Stellar did not answer', false], ['while Stellar has not answered', true]])(
    'keeps the payment on the screen when the anchor gives up %s',
    async (_case, waiting) => {
      if (waiting) horizon.submitTransaction.mockReturnValue(new Promise(() => {}))
      await pay()
      mockAnchorStatus.mockResolvedValue({ id: 'w1', status: 'expired' })
      await act(async () => { await jest.advanceTimersByTimeAsync(4_100) })
      await screen.findByText('Something went wrong')
      expect(screen.getByRole('status').textContent).toMatch(/may have gone through\. Ask anchor\.example about it/)
      expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(sentHash())
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    },
  )

  it('says it failed when Stellar refused it', async () => {
    horizon.submitTransaction.mockRejectedValue(Object.assign(new Error('Refused'), { response: { status: 400 } }))
    await pay()
    await screen.findByText('Something went wrong')
    expect(button('Try again')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /ledger/ })).toBeNull()
  })
})

describe('Bulk payout', () => {
  const list = async (...rows: string[]) => {
    const page = render(<BulkPayoutPage />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: `recipient,amount,asset,issuer,memo\n${rows.join('\n')}` } })
    await press('Validate rows')
    return page
  }
  const payOut = async (...rows: string[]) => {
    const page = await list(...rows)
    await press(/^Sign & send/)
    return page
  }
  const TO_CONTRACT = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5,1,XLM,,'
  const lineOf = (row: number) => screen.getByText(new RegExp(`^Row ${row}:`)).parentElement?.parentElement as HTMLElement

  // Breaks: a row that may have been paid reads as failed, and is put in the next list.
  it('does not call a row failed when the network did not answer', async () => {
    await payOut(`${PAYEE},1,XLM,,`)
    await waitFor(() => expect(horizon.submitTransaction).toHaveBeenCalledTimes(1))
    await act(async () => { await jest.advanceTimersByTimeAsync(11_000) })
    await screen.findByText('0 of 1 sent, 1 not confirmed')
    expect(lineOf(1).textContent).toContain('Not confirmed yet')
    expect(lineOf(1).textContent).toContain('before you pay this row again')
    expect(lineOf(1).textContent).not.toMatch(/✗|Failed/)
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(sentHash())
  })

  // Breaks: the next row is built on a sequence number that this one is about to use, and is refused.
  it('looks a row up that got no answer before it starts the next', async () => {
    soroban.sendTransaction.mockRejectedValueOnce(new Error('Failed to fetch'))
    horizon.submitTransaction.mockResolvedValue({ hash: 'cd'.repeat(32) })
    await payOut(TO_CONTRACT, `${PAYEE},2,XLM,,`)
    await waitFor(() => expect(soroban.getTransaction).toHaveBeenCalled())
    expect(horizon.loadAccount).not.toHaveBeenCalled()
    soroban.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
    await act(async () => { await jest.advanceTimersByTimeAsync(1_100) })
    await screen.findByText('2 of 2 sent')
    expect(soroban.getTransaction).toHaveBeenCalledWith(soroban.sendTransaction.mock.calls[0][0].hash().toString('hex'))
  })

  it('says in words why a row was refused', async () => {
    horizon.submitTransaction.mockRejectedValue(Object.assign(new Error('Request failed with status code 400'), {
      response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } } } },
    }))
    await payOut(`${PAYEE},1,XLM,,`)
    await screen.findByText('0 of 1 sent')
    expect(lineOf(1).textContent).toMatch(/✗ Failed.*enough of that asset/)
    expect(screen.queryByRole('link', { name: /ledger/ })).toBeNull()
  })

  // Breaks: Stellar refuses every row with a memo in an asset other than XLM.
  it('pays an account in any asset with its memo', async () => {
    horizon.submitTransaction.mockResolvedValue({ hash: 'cd'.repeat(32) })
    await payOut(`${PAYEE},1,USDC,${PAYEE},payroll`)
    await screen.findByText('1 of 1 sent')
    const sent = horizon.submitTransaction.mock.calls[0][0]
    expect(sent.memo.value.toString()).toBe('payroll')
    expect(sent.operations).toEqual([expect.objectContaining({ type: 'payment', destination: PAYEE, amount: '1.0000000' })])
  })

  it('says who issues each coin before it is paid', async () => {
    await list(`${PAYEE},1,XLM,,`, `${PAYEE},2,USDC,${USDC_TESTNET_ISSUER},`, `${PAYEE},3,USDC,${PAYEE},`)
    const said = document.body.textContent!
    expect(said).toContain('Issued by Circle')
    expect(said).toContain(`Veil does not know this coin. Its issuer is ${PAYEE}.`)
  })

  // Breaks: a new tab finds no record under the empty name, and the same list is paid again.
  it('asks for the wallet to be unlocked when this tab has none open', async () => {
    walletSession.removeItem('invisible_wallet_address')
    walletLocal.setItem('veil_signer_secret', spending.secret())
    await payOut(`${PAYEE},1,XLM,,`)
    expect(useRouter().replace).toHaveBeenCalledWith('/lock')
    await act(async () => { await jest.advanceTimersByTimeAsync(1_000) })
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
    expect(Object.keys(localStorage).filter((name) => name.includes('bulk_payout'))).toEqual([])
  })

  // Breaks: a list that another window has paid is paid again, and what is known of it is written over.
  it('shows the payout another window made of it, and sends nothing', async () => {
    const wallet = walletSession.getItem('invisible_wallet_address')!
    await list(`${PAYEE},1,XLM,,`)
    const kept = {
      rows: [{ recipient: PAYEE, amount: '1', assetCode: 'XLM', issuer: null, memo: '' }],
      outcomes: [{ row: 1, status: 'success' as const, txHash: 'ef'.repeat(32) }],
      sending: null,
    }
    keepPayout(wallet, kept)
    await press(/^Sign & send/)
    await screen.findByText('1 of 1 sent')
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
    expect(readPayout(wallet)).toEqual(kept)
  })

  // Breaks: the record says "Not sent" of a row that is sent a moment later.
  it('does not send a row that was still being prepared when the page was left', async () => {
    const ready = horizon.loadAccount.getMockImplementation()!
    let answer: () => void = () => {}
    horizon.loadAccount.mockImplementation(() => new Promise((resolve) => { answer = () => resolve(ready()) }))
    const { unmount } = await payOut(`${PAYEE},1,XLM,,`)
    await waitFor(() => expect(horizon.loadAccount).toHaveBeenCalled())
    unmount()
    render(<BulkPayoutPage />)
    await screen.findByText(/^Row 1:/)
    expect(lineOf(1).textContent).toContain('Not sent')
    await act(async () => { answer(); await jest.advanceTimersByTimeAsync(1_000) })
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
    expect(readPayout(walletSession.getItem('invisible_wallet_address')!)?.outcomes).toEqual([])
  })

  // Breaks: the page comes back empty, and the rows that were paid are paid again.
  it('says which rows were paid after it was left part way, and pays no more of them', async () => {
    const landed: ((sent: { hash: string }) => void)[] = []
    horizon.submitTransaction.mockImplementation(() => new Promise((resolve) => { landed.push(resolve) }))
    const { unmount } = render(<BulkPayoutPage />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: `recipient,amount,asset,issuer,memo\n${[1, 2, 3].map((n) => `${PAYEE},${n},XLM,,`).join('\n')}` } })
    await press('Validate rows')
    await press(/^Sign & send 3/)
    await waitFor(() => expect(landed).toHaveLength(1))
    expect(screen.queryByRole('button', { name: /Back/ })).toBeNull()
    await act(async () => { landed[0]({ hash: 'ab'.repeat(32) }) })
    await waitFor(() => expect(landed).toHaveLength(2))
    unmount()

    // Row 2 was being sent, and row 3 was not.
    const second = horizon.submitTransaction.mock.calls[1][0].hash().toString('hex')
    const again = render(<BulkPayoutPage />)
    await screen.findByText('1 of 3 sent, 1 not confirmed')
    expect(screen.getByText(/^Row 1:/).parentElement?.textContent).toContain('✓ ab')
    expect(screen.getByText(/^Row 2:/).parentElement?.textContent).toContain('Not confirmed yet')
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(second)
    expect(screen.getByText(/^Row 3:/).parentElement?.textContent).toContain('Not sent')
    again.unmount()

    await act(async () => { landed[1]({ hash: 'cd'.repeat(32) }); await jest.advanceTimersByTimeAsync(5_000) })
    expect(landed).toHaveLength(2)
    render(<BulkPayoutPage />)
    await screen.findByText('2 of 3 sent')
    await press('Done')
    cleanup()
    render(<BulkPayoutPage />)
    expect(button('Validate rows')).toBeTruthy()
  })

  it('asks again when a look at a sent row fails', async () => {
    soroban.getTransaction.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue({ status: 'SUCCESS' })
    await payOut(TO_CONTRACT)
    await act(async () => { await jest.advanceTimersByTimeAsync(1_100) })
    await screen.findByText('1 of 1 sent')
  })
})

describe('Pay per use', () => {
  const pay = async () => {
    render(<PayPerUsePage />)
    await press('Check the price')
    await press(/^Pay 0\.01/)
  }
  const paid = { offer: mockOffer, settlement: { success: true, transaction: 'ab'.repeat(32) } }

  // Breaks: the answer to a payment cannot be read, and the same payment is offered again as if nothing was paid.
  it('is paid when only the answer could not be read', async () => {
    mockPayAndFetch.mockResolvedValue({ response: { status: 200, text: async () => { throw new TypeError('network error') } }, paid })
    await pay()
    await screen.findByText(/^Paid 0\.01 USDC\. Its answer could not be read\./)
    expect(screen.queryByRole('button', { name: /^Pay 0\.01/ })).toBeNull()
  })

  // Breaks: the allowance is drawn from again.
  it('is not offered again when it is not known if the allowance was drawn from', async () => {
    mockPayAndFetch.mockRejectedValue(new UnconfirmedTransactionError('It may have moved.', 'cd'.repeat(32), null))
    await pay()
    expect((await screen.findByRole('alert')).textContent).toContain('It may have moved.')
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain('cd'.repeat(32))
    expect(screen.queryByRole('button', { name: /^Pay 0\.01/ })).toBeNull()
  })

  it('may be paid when no answer came at all', async () => {
    mockPayAndFetch.mockResolvedValue({ response: null, paid: { ...paid, settlement: null } })
    await pay()
    await screen.findByText(/^The payment was sent, but the server did not confirm it\./)
    expect(screen.queryByRole('button', { name: /^Pay 0\.01/ })).toBeNull()
  })
})

describe('Bills', () => {
  const fillIn = async () => {
    mockPayBill.mockResolvedValue({ id: 'order-0001', wallet: PAYEE })
    mockBillStatus.mockResolvedValue({ status: 'pending' })
    render(<BillsPage />)
    await act(async () => { await jest.advanceTimersByTimeAsync(10) })
    fireEvent.change(screen.getByTestId('airtime-phone-input'), { target: { value: '08035124471' } })
    fireEvent.change(screen.getByTestId('airtime-amount-input'), { target: { value: '1000' } })
    fireEvent.click(button('xlm'))
    await act(async () => { await jest.advanceTimersByTimeAsync(10) })
    await press(/^Continue/)
  }
  const buy = async () => {
    await fillIn()
    await press(/^Pay|^Confirm|^Buy|^Send/)
    await waitFor(() => expect(horizon.submitTransaction).toHaveBeenCalledTimes(1))
  }

  // Breaks: a second order is made, and paid, while the first may have been paid.
  it('follows the order when the network did not answer, and does not offer to pay again', async () => {
    await buy()
    await screen.findByText('Not known yet')
    await act(async () => { await jest.advanceTimersByTimeAsync(130_000) })
    expect(screen.getByText(/nobody has confirmed it yet\. Do not pay again/)).toBeTruthy()
    expect(screen.queryByText(/left this wallet|Buy again/)).toBeNull()
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(sentHash())
  })

  // Breaks: a refund is promised for money that may never have left.
  it('promises no refund when the order fails and the payment was not confirmed', async () => {
    await buy()
    mockBillStatus.mockResolvedValue({ status: 'cancelled' })
    await act(async () => { await jest.advanceTimersByTimeAsync(20_000) })
    await screen.findByText('The top-up failed')
    const failed = screen.getByTestId('airtime-open')
    expect(failed.textContent).toContain('Veil does not know if it left this wallet')
    expect(failed.textContent).not.toMatch(/is being returned|on its way back|Nothing for you to do/)
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(sentHash())
  })

  const network = getNetworkName()
  const payments = () => horizon.submitTransaction.mock.calls.length
  /** What the network says of the last one. */
  const became = (status: string) => {
    globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: { status } }) })) as unknown as typeof fetch
  }
  const before = globalThis.fetch
  afterEach(() => { globalThis.fetch = before })

  // Breaks: Veil knows that the last top-up was paid, and pays a second one without a word.
  it('says once that the last top-up went through, in view, and makes no order then', async () => {
    const shown: string[] = []
    Element.prototype.scrollIntoView = function () { shown.push(this.textContent!) }
    keepTrade(network, spending.publicKey(), { hash: 'ab'.repeat(32), until: null, what: 'order-0000' }, 'airtime')
    became('SUCCESS')
    await fillIn()
    await press(/^Pay|^Confirm|^Buy|^Send/)
    await screen.findByText(/^The payment for your last top-up went through, so nothing more was paid now\./)
    expect(shown).toEqual([expect.stringMatching(/^The payment for your last top-up went through/)])
    expect([mockPayBill.mock.calls.length, payments()]).toEqual([0, 0])
    // Back where the last purchases are listed. A second one is the person's own choice.
    expect(screen.getByTestId('airtime-phone-input')).toBeTruthy()
    await press(/^Continue/)
    await press(/^Pay|^Confirm|^Buy|^Send/)
    await waitFor(() => expect(payments()).toBe(1))
  })

  const LAST = { orderId: 'order-0000', customerRef: 'customer-1', category: 'airtime' as const, identifier: '08035124471', amount: 1_000, asset: 'xlm', status: 'pending', time: 1 }

  it('the last top-up, when it went through, is listed with its payment', async () => {
    await fillIn()
    saveBillOrder(LAST)
    keepTrade(network, spending.publicKey(), { hash: 'ab'.repeat(32), until: null, what: 'order-0000' }, 'airtime')
    became('SUCCESS')
    await press(/^Pay|^Confirm|^Buy|^Send/)
    await screen.findByText(/^The payment for your last top-up went through/)
    expect(getBillOrders()).toMatchObject([{ orderId: 'order-0000', txHash: 'ab'.repeat(32) }])
  })

  it('the last top-up, when it never went through, is no purchase', async () => {
    await fillIn()
    saveBillOrder(LAST)
    keepTrade(network, spending.publicKey(), { hash: 'ab'.repeat(32), until: null, what: 'order-0000' }, 'airtime')
    became('FAILED')
    await press(/^Pay|^Confirm|^Buy|^Send/)
    await waitFor(() => expect(payments()).toBe(1))
    // Nor is the new one, which the network refused as well.
    await waitFor(() => expect(getBillOrders()).toEqual([]))
  })

  it('goes on at once when the last one never went through', async () => {
    keepTrade(network, spending.publicKey(), { hash: 'ab'.repeat(32), until: null, what: 'order-0000' }, 'airtime')
    became('FAILED')
    await fillIn()
    await press(/^Pay|^Confirm|^Buy|^Send/)
    await waitFor(() => expect(payments()).toBe(1))
  })

  // Breaks: the page says that the airtime came, and stops the next purchase to say it again.
  it('keeps nothing of a payment once the airtime came', async () => {
    await buy()
    await waitFor(() => expect(sentTrade(network, spending.publicKey(), 'airtime')).not.toBeNull())
    mockBillStatus.mockResolvedValue({ status: 'completed' })
    await act(async () => { await jest.advanceTimersByTimeAsync(20_000) })
    await screen.findByText('The airtime is sent')
    expect(sentTrade(network, spending.publicKey(), 'airtime')).toBeNull()
  })

  it.each([
    ['SUCCESS', /Your XLM is sent\. The airtime comes next\./],
    ['FAILED', /Your payment did not go through, and nothing left your wallet\. You can pay again\./],
  ])('opened again, shows the one in doubt and then what became of its payment: %s', async (status, said) => {
    await buy()
    await screen.findByText('Not known yet')
    cleanup()
    render(<BillsPage />)
    await screen.findByText('Not known yet')
    expect(screen.queryByTestId('airtime-phone-input')).toBeNull()
    became(status)
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000) })
    expect(document.body.textContent).toMatch(said)
    expect(sentTrade(network, spending.publicKey(), 'airtime')).toBeNull()
    expect(getBillOrders().map(({ txHash }) => txHash)).toEqual(status === 'SUCCESS' ? [sentHash()] : [])
  })
})
