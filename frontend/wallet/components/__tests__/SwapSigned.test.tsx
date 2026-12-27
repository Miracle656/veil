/** Swap on mainnet: what is signed is what the check shows, and one that nobody confirmed is not made again. Nothing here reaches a network. */
process.env.NEXT_PUBLIC_WRAITH_URL = 'https://fees.invalid'
process.env.NEXT_PUBLIC_SOROSWAP_API_KEY = 'x'
localStorage.setItem('veil_network', 'mainnet')
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Asset, Contract, Keypair, Memo, Networks, Operation, SorobanDataBuilder, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
const mockPasskey = jest.fn(async () => undefined)
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: () => mockPasskey() }))
const mockRouter = { quote: jest.fn(), build: jest.fn() }
jest.mock('@soroswap/sdk', () => ({
  SoroswapSDK: jest.fn(() => mockRouter),
  SupportedNetworks: { TESTNET: 'testnet', MAINNET: 'mainnet' },
  SupportedProtocols: {},
  TradeType: { EXACT_IN: 'EXACT_IN' },
}))
const mockHorizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn(), strictSendPaths: jest.fn(), transactions: jest.fn() }
const mockNode = { simulateTransaction: jest.fn(), sendTransaction: jest.fn(), getTransaction: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => mockHorizon) }, rpc: { ...actual.rpc, Server: jest.fn(() => mockNode) } }
})

import SwapPage from '../../app/swap/page'
import { getUsdcIssuer } from '../../lib/network'
import { VEIL_FEE_ACCOUNT } from '../../lib/platformFee'
import { walletSession } from '../../lib/walletStorage'

const me = Keypair.random()
const other = Keypair.random().publicKey()
const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: getUsdcIssuer(), balance: '1.0000000' }
const xlm = { asset_type: 'native', balance: '5000.0000000', selling_liabilities: '0', buying_liabilities: '0' }
const holding = (...balances: unknown[]) => ({ balances, subentry_count: balances.length - 1, num_sponsoring: 0, num_sponsored: 0 })
let account = holding(usdc, xlm)
/** What the server says the fee is, each time it is asked. */
let fees: unknown[]
/** What a node says when a transaction is looked up. */
let node: string
const feeOf = (amount: string, destination = VEIL_FEE_ACCOUNT) => ({ amount, assetCode: 'XLM', assetIssuer: null, destination })
const [paid, got] = [Asset.native().contractId(Networks.PUBLIC), new Asset('USDC', getUsdcIssuer()).contractId(Networks.PUBLIC)]
const quoteOf = (out: bigint) => ({ assetIn: paid, assetOut: got, amountOut: out, otherAmountThreshold: (out * 9_950n) / 10_000n, priceImpactPct: '0', routePlan: [] })

beforeEach(() => {
  jest.clearAllMocks()
  for (const key of Object.keys(localStorage)) if (key !== 'veil_network') localStorage.removeItem(key)
  sessionStorage.clear()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  account = holding(usdc, xlm)
  ;[fees, node] = [[], 'NOT_FOUND']
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', me.secret())
  globalThis.fetch = jest.fn(async (asked: unknown, options?: { body?: string }) => {
    if (String(asked).includes('/fees')) {
      const fee = fees.length > 1 ? fees.shift() : fees[0]
      return { ok: true, status: 200, json: async () => ({ enabled: !!fee, fees: { XLM: fee } }) }
    }
    if (options?.body?.includes('getTransaction')) {
      const { id } = JSON.parse(options.body)
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: { status: node, latestLedgerCloseTime: String(Math.floor(Date.now() / 1000)) } }) }
    }
    return { ok: true, status: 200, json: async () => account }
  }) as unknown as typeof fetch
  mockHorizon.loadAccount.mockImplementation(async () => Object.assign(new Account(me.publicKey(), '1'), account))
  mockHorizon.submitTransaction.mockImplementation(async (tx: { hash(): Buffer }) => ({ hash: tx.hash().toString('hex') }))
  mockHorizon.strictSendPaths.mockReturnValue({
    call: async () => ({ records: [{ destination_amount: '2.0000000', destination_asset_type: 'credit_alphanum4', destination_asset_code: 'USDC', destination_asset_issuer: getUsdcIssuer(), path: [] }] }),
  })
  mockRouter.quote.mockRejectedValue(new Error('down'))
  mockNode.sendTransaction.mockImplementation(async (tx: { hash(): Buffer }) => ({ status: 'PENDING', hash: tx.hash().toString('hex') }))
  mockNode.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
  mockNode.simulateTransaction.mockResolvedValue({ _parsed: true, id: '1', latestLedger: 1, events: [], minResourceFee: '1000', transactionData: new SorobanDataBuilder(), result: { auth: [], retval: xdr.ScVal.scvVoid() } })
})
afterEach(() => jest.restoreAllMocks())

const button = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
function open() {
  cleanup()
  window.history.replaceState(null, '', '/swap?from=XLM&to=USDC&amount=10')
  render(<SwapPage />)
}
async function check() {
  open()
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 4_000 })
  fireEvent.click(button(/^Review/))
  await waitFor(() => expect(button(/passkey/).disabled).toBe(false))
  return document.body.textContent!
}
const confirm = () => act(async () => { fireEvent.click(button(/passkey/)) })
type Signed = { type: string; amount?: string; sendAmount?: string; destMin?: string; destination?: string }
const signed = (at = 0): Signed[] => mockHorizon.submitTransaction.mock.calls[at][0].operations

describe('Veil’s fee', () => {
  it('is on the check, and is the one that is signed', async () => {
    fees = [feeOf('0.15'), feeOf('0.12')]
    const said = await check()
    expect(said).toContain('Veil’s fee0.15 XLM')
    // Two steps, each with its bid.
    expect(said).toContain('Network feeup to 0.02 XLM')
    expect(said).toContain('Never less than1.99 USDC')
    await confirm()
    await screen.findByText('It went through')
    expect(signed()).toMatchObject([
      { type: 'pathPaymentStrictSend', sendAmount: '10.0000000', destMin: '1.9900000', destination: me.publicKey() },
      { type: 'payment', amount: '0.1500000', destination: VEIL_FEE_ACCOUNT },
    ])
    expect(signed()).toHaveLength(2)
    expect(mockHorizon.submitTransaction.mock.calls[0][0].fee).toBe('200000')
  })

  it.each([['larger than Veil charges', feeOf('4900')], ['for somebody else', feeOf('0.15', other)]])('%s: there is none, on the check or in what is signed', async (_, says) => {
    fees = [says]
    const said = await check()
    expect(said).not.toContain('Veil’s fee')
    expect(said).toContain('Network feeup to 0.01 XLM')
    await confirm()
    await screen.findByText('It went through')
    expect(signed()).toHaveLength(1)
  })

  it('stands on the check that it was asked for, which waits for it, and on no other', async () => {
    let late = (_: unknown) => {}
    const asked = globalThis.fetch as jest.Mock
    const answers = asked.getMockImplementation()!
    asked.mockImplementation((url: unknown, options?: unknown) =>
      String(url).includes('/fees?amount=10') ? new Promise((resolve) => { late = resolve }) : answers(url, options))
    fees = [feeOf('0.15')]
    open()
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 4_000 })
    fireEvent.click(button(/^Review/))
    await waitFor(() => expect(asked).toHaveBeenCalledWith(expect.stringContaining('/fees?amount=10'), expect.anything()))
    expect(button(/passkey/).disabled).toBe(true)
    fireEvent.click(button(/^Change it/))
    fireEvent.change(screen.getByLabelText('You pay'), { target: { value: '20' } })
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 4_000 })
    fireEvent.click(button(/^Review/))
    await waitFor(() => expect(button(/passkey/).disabled).toBe(false))
    await act(async () => late({ ok: true, status: 200, json: async () => ({ enabled: true, fees: { XLM: feeOf('0.12') } }) }))
    expect(document.body.textContent).toContain('You pay20 XLM')
    expect(document.body.textContent).toContain('Veil’s fee0.15 XLM')
  })

  it('a coin that is held for the first time is one step more', async () => {
    account = holding(xlm)
    fees = [feeOf('0.15')]
    expect(await check()).toContain('Network feeup to 0.03 XLM')
    await confirm()
    await screen.findByText('It went through')
    expect(signed().map(({ type }) => type)).toEqual(['changeTrust', 'pathPaymentStrictSend', 'payment'])
  })
})

describe('through the router', () => {
  const built = (to: string, amount: bigint) =>
    new TransactionBuilder(new Account(me.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.PUBLIC })
      .addOperation(new Contract(paid).call('transfer', nativeToScVal(me.publicKey(), { type: 'address' }), nativeToScVal(to, { type: 'address' }), nativeToScVal(amount, { type: 'i128' })))
      .setTimeout(60).build().toXDR()

  it('only the swap that the check shows is signed', async () => {
    mockRouter.quote.mockResolvedValue(quoteOf(20_000_000n))
    mockRouter.build.mockResolvedValue({ xdr: built(other, 49_900_000_000n) })
    expect(await check()).toContain('Never less than1.99 USDC')
    await confirm()
    await screen.findByText(/was not the one shown, so it was not signed and nothing was sent/)
    expect(mockNode.sendTransaction).not.toHaveBeenCalled()
  })

  it('a payment on Stellar’s own exchange is sent when it is what the check shows, and not otherwise', async () => {
    const routed = (destMin: string) => new TransactionBuilder(new Account(me.publicKey(), '900'), { fee: '100', networkPassphrase: Networks.PUBLIC })
      .addOperation(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destAsset: new Asset('USDC', getUsdcIssuer()), destMin, destination: me.publicKey(), path: [] }))
      .addMemo(Memo.text('SoroswapAggregator')).setTimeout(60).build().toXDR()
    mockRouter.quote.mockResolvedValue(quoteOf(20_000_000n))
    mockRouter.build.mockResolvedValueOnce({ xdr: routed('1.5') })
    await check()
    await confirm()
    await screen.findByText(/was not the one shown/)
    expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()

    mockRouter.build.mockResolvedValueOnce({ xdr: routed('1.99') })
    await check()
    await confirm()
    await screen.findByText('It went through')
    expect(signed()).toMatchObject([{ type: 'pathPaymentStrictSend', sendAmount: '10.0000000', destMin: '1.9900000' }])
    expect(mockHorizon.submitTransaction.mock.calls[0][0].sequence).toBe('2')
    expect(mockNode.simulateTransaction).not.toHaveBeenCalled()
  })

  it('an account that nobody answers about is not waited for without an end, and nothing is sent', async () => {
    mockRouter.quote.mockResolvedValue(quoteOf(20_000_000n))
    mockRouter.build.mockResolvedValueOnce({
      xdr: new TransactionBuilder(new Account(me.publicKey(), '900'), { fee: '100', networkPassphrase: Networks.PUBLIC })
        .addOperation(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destAsset: new Asset('USDC', getUsdcIssuer()), destMin: '1.99', destination: me.publicKey(), path: [] }))
        .setTimeout(60).build().toXDR(),
    })
    await check()
    mockHorizon.loadAccount.mockReturnValueOnce(new Promise(() => {}))
    jest.useFakeTimers()
    try {
      await confirm()
      await act(async () => { await jest.advanceTimersByTimeAsync(11_000) })
      expect(document.body.textContent).toContain('Nothing was sent. Veil could not read your account just now. Check your connection.')
      expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })

  it('a new price is taken only when it keeps the least that was shown', async () => {
    mockRouter.quote.mockResolvedValueOnce(quoteOf(20_000_000n)).mockResolvedValue(quoteOf(10_000_000n))
    await check()
    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + 31_000)
    await confirm()
    await screen.findByText(/The price has moved since this was shown, so nothing was sent/)
    expect(mockRouter.build).not.toHaveBeenCalled()
  })
})

it('the check opens with the price of the amount that is typed, not of the one before', async () => {
  await check()
  fireEvent.click(button(/^Change it/))
  fireEvent.change(screen.getByLabelText('You pay'), { target: { value: '100' } })
  expect(button(/^Review/).disabled).toBe(true)
  mockHorizon.strictSendPaths.mockReturnValue({
    call: async () => ({ records: [{ destination_amount: '20.0000000', destination_asset_type: 'credit_alphanum4', destination_asset_code: 'USDC', destination_asset_issuer: getUsdcIssuer(), path: [] }] }),
  })
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 4_000 })
  fireEvent.click(button(/^Review/))
  expect(document.body.textContent).toContain('Never less than19.9 USDC')
})

describe('one whose answer got lost', () => {
  it('is not made again before it is known what became of it, also when the page was closed', async () => {
    mockHorizon.submitTransaction.mockRejectedValueOnce(new Error('Network Error'))
    await check()
    await confirm()
    await screen.findByText('Sent, not confirmed yet')
    open()
    await screen.findByText(/^10 XLM for USDC\. Stellar has not said yet/)
    expect(screen.queryByRole('button', { name: /Review|passkey/ })).toBeNull()

    node = 'SUCCESS'
    open()
    await screen.findByText(/You swapped 10 XLM for USDC/)
    expect(mockHorizon.submitTransaction).toHaveBeenCalledTimes(1)
    await check()
    await confirm()
    await screen.findByText('It went through')
    expect(mockHorizon.submitTransaction).toHaveBeenCalledTimes(2)
  })

  it('a no of the network is a no, and the next one goes', async () => {
    mockHorizon.submitTransaction.mockRejectedValueOnce({ response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_auth' } } } } })
    await check()
    await confirm()
    await screen.findByText('The swap failed')
    await check()
    await confirm()
    await screen.findByText('It went through')
  })
})
