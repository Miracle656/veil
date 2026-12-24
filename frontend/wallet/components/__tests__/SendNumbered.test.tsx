/**
 * Send (app/send) with an M address, an ordinary account's with a number in it:
 * what the field takes on both networks, what is said, and what is signed. The
 * real code from the form to the bytes, behind a stand-in for Horizon.
 * SendDeposit.test.tsx has the addresses on a wallet's contract (W).
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair, Networks, Transaction, type Operation } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: jest.fn() }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getDeploymentState: async () => 'undeployed' }))
const mockOn: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetworkName: () => mockOn.name, getNetwork: () => real.NETWORKS[mockOn.name] }
})
const horizon = { loadAccount: jest.fn(), submitTransaction: jest.fn(), fetchTimebounds: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  const Server = jest.fn((url: string) => Object.assign(new actual.Horizon.Server(url), horizon))
  return { ...actual, Horizon: { ...actual.Horizon, Server } }
})

import { Account } from '@stellar/stellar-sdk'
import SendPage from '../../app/send/page'
import { sendPathFor } from '../../lib/connect'
import { writePending } from '../../lib/connectWindow'
import { settlePaid } from '../../lib/depositsPaid'
import { issuerOf } from '../../lib/depositToPay'
import { fetchPlatformFee } from '../../lib/platformFee'
import { encodeSpendingAddress } from '../../lib/spendingAddress'
import { readDepositsTry } from '../../lib/depositsOpen'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const spending = Keypair.random()
const SHOP = Keypair.random().publicKey()
const FRIEND = Keypair.random().publicKey()
const ID = '12345678901234567891'
const M = encodeSpendingAddress(SHOP, ID)
const PASSPHRASE = { testnet: Networks.TESTNET, mainnet: Networks.PUBLIC }
const xlm = (balance = '500.0000000') => ({ asset_type: 'native', balance, selling_liabilities: '0', buying_liabilities: '0' })
const usdc = () => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuerOf('USDC', mockOn.name), balance: '100.0000000', limit: '1000.0000000', is_authorized: true })
const passkey = jest.fn()
HTMLElement.prototype.scrollIntoView = jest.fn(async () => {}) as never

/** Who is on Stellar. The shop asks for a memo (SEP-29), which the number takes the place of. */
let accounts: Record<string, () => object[]>
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  mockOn.name = 'testnet'
  global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch') }) as never
  walletSession.setItem('veil_signer_secret', spending.secret())
  walletLocal.setItem('veil_signer_public_key', spending.publicKey())
  walletLocal.setItem('invisible_wallet_key_id', btoa('a passkey'))
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  passkey.mockReset().mockResolvedValue({})
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: passkey } })
  ;(fetchPlatformFee as jest.Mock).mockReset().mockResolvedValue(null)
  accounts = { [spending.publicKey()]: () => [usdc(), xlm()], [SHOP]: () => [xlm()] }
  horizon.loadAccount.mockReset().mockImplementation(async (id: string) => {
    if (!accounts[id]) throw Object.assign(new Error('Not Found'), { response: { status: 404 } })
    return Object.assign(new Account(id, '41'), {
      balances: accounts[id](), subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, data_attr: id === SHOP ? { 'config.memo_required': 'MQ==' } : {},
    })
  })
  horizon.fetchTimebounds.mockReset().mockResolvedValue({ minTime: 0, maxTime: 1_900_000_000 })
  horizon.submitTransaction.mockReset().mockImplementation(async (tx: Transaction) => ({ hash: tx.hash().toString('hex') }))
})

const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement
const to = () => field(/^To$/)
const type = (input: HTMLInputElement, value: string) => act(async () => { fireEvent.change(input, { target: { value } }) })
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const text = () => document.body.textContent!.replace(/ /g, ' ')
const row = (name: string) => screen.getByText(name).nextElementSibling!.textContent!

async function openSend(path = '/send') {
  window.history.replaceState(null, '', path)
  await act(async () => { render(<SendPage />) })
  await screen.findByText(/available/)
}
async function inXlm() {
  await act(async () => { fireEvent.click(button(/^Pay with/)) })
  await act(async () => { fireEvent.click(screen.getByRole('option', { name: /XLM/ })) })
}
async function pay() {
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
  await act(async () => { fireEvent.click(button(/^Review/)) })
  await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
}
const confirm = async () => {
  await act(async () => { fireEvent.click(button('Confirm & sign')) })
  await screen.findByRole('heading', { name: 'Sent' }, { timeout: 3_000 })
}
/** What was sent, read again from its bytes for the network the person is on. */
function paid() {
  expect(horizon.submitTransaction).toHaveBeenCalledTimes(1)
  const tx = new Transaction(horizon.submitTransaction.mock.calls[0][0].toXDR(), PASSPHRASE[mockOn.name])
  expect(spending.verify(tx.hash(), tx.signatures[0].signature())).toBe(true)
  expect(tx.memo.type).toBe('none')
  return (tx.operations as Operation.Payment[]).map(({ type: is, destination, amount, asset }) => [is, destination, amount, asset.toString()])
}

describe('an M address', () => {
  it.each(['testnet', 'mainnet'] as const)('is paid on %s by anybody, with its number, and the check shows all of it', async (network) => {
    mockOn.name = network
    await openSend()
    await inXlm()
    await type(field(/^Amount in/), '25.5')
    await type(to(), M)
    await waitFor(() => expect(text()).toContain('This address has a number in it, so that they know who paid.'))
    // It may be an exchange's: it is not called a deposit address of Veil's, and no limit of those is put on it.
    expect(text()).not.toMatch(/at most 10|New with real money|Test money/)
    expect(screen.queryByLabelText(/^Memo/)).toBeNull()
    await pay()
    expect(row('To')).toContain(M)
    expect(row('The account in it')).toContain(SHOP)
    expect(row('The number in it')).toBe(ID)
    expect(passkey).not.toHaveBeenCalled()
    await confirm()
    expect(paid()).toEqual([['payment', M, '25.5000000', 'native']])
    expect(screen.queryByText(/See it on the pay page/)).toBeNull()
  })

  it('is paid in the very USDC of the network, with the fee that was shown', async () => {
    mockOn.name = 'mainnet'
    accounts[SHOP] = () => [xlm(), usdc()]
    accounts[FRIEND] = () => [xlm(), usdc()]
    ;(fetchPlatformFee as jest.Mock).mockResolvedValue({ amount: '0.0625', assetCode: 'USDC', assetIssuer: issuerOf('USDC', 'mainnet'), destination: FRIEND })
    await openSend()
    await type(field(/^Amount in/), '12.5')
    await type(to(), M)
    await pay()
    expect(row('Veil\'s fee')).toBe('0.0625 USDC')
    await confirm()
    const asset = `USDC:${issuerOf('USDC', 'mainnet')}`
    expect(paid()).toEqual([['payment', M, '12.5000000', asset], ['payment', FRIEND, '0.0625000', asset]])
  })

  it('is refused when its account is not on Stellar, or cannot hold the asset', async () => {
    await openSend()
    await type(field(/^Amount in/), '5')
    await type(to(), M)
    await screen.findByText(/cannot hold USDC yet/)
    expect(button(/^Review/).disabled).toBe(true)
    await type(to(), encodeSpendingAddress(FRIEND, '7'))
    await screen.findByText(/is not on the test network yet, so nothing can be paid to it/)
    expect(button(/^Review/).disabled).toBe(true)
  })

  it('is refused when a letter of it is wrong', async () => {
    await openSend()
    await inXlm()
    await type(field(/^Amount in/), '5')
    await type(to(), M.slice(0, 30) + (M[30] === 'A' ? 'B' : 'A') + M.slice(31))
    expect(text()).toContain('This address is not right. Copy the whole of it again.')
    expect(button(/^Review/).disabled).toBe(true)
  })

  // The one wallet somebody has is enough to try an address of their own with a real payment.
  it('is paid when it is the person’s own, with no fee of Veil’s, and it is said that the balance stays the same', async () => {
    mockOn.name = 'mainnet'
    ;(fetchPlatformFee as jest.Mock).mockResolvedValue({ amount: '0.1', assetCode: 'USDC', assetIssuer: issuerOf('USDC', 'mainnet'), destination: FRIEND })
    const own = encodeSpendingAddress(spending.publicKey(), ID)
    await openSend()
    await type(field(/^Amount in/), '1')
    await type(to(), own)
    await waitFor(() => expect(text()).toContain('This address is your own. The money goes out and comes straight back to your spending account'))
    expect(row('You keep')).toBe('100 USDC')
    await pay()
    expect(text()).toContain('This address is your own.')
    expect(screen.queryByText('Veil\'s fee')).toBeNull()
    await confirm()
    expect(paid()).toEqual([['payment', own, '1.0000000', `USDC:${issuerOf('USDC', 'mainnet')}`]])
  })

  it('takes out a memo that was typed for another address, and says so', async () => {
    await openSend()
    await inXlm()
    await type(field(/^Amount in/), '5')
    await type(to(), FRIEND)
    await type(field(/^Memo/), 'order 7')
    await type(to(), M)
    await waitFor(() => expect(text()).toContain('The memo you typed was taken out.'))
    await pay()
    expect(screen.queryByText('Memo')).toBeNull()
    await confirm()
    paid()
  })

  it('is not paid with a memo that came with it until the person took that out', async () => {
    await openSend(`/send?to=${M}&amount=5&asset=XLM&memo=order7`)
    expect(field(/^Memo/).value).toBe('order7')
    expect(screen.getByRole('alert').textContent).toMatch(/takes no memo/)
    expect(button(/^Review/).disabled).toBe(true)
  })

  it('is paid for an app that asked for it, without a memo and in the asset it is priced in', async () => {
    accounts[SHOP] = () => [xlm(), usdc()]
    const request = { type: 'pay', id: 'request-0001', to: M, amount: '5', asset: 'USDC', reference: 'order7' } as const
    await openSend(sendPathFor(request, issuerOf('USDC', 'testnet')!))
    expect(to().value).toBe(M)
    expect(screen.queryByRole('alert')).toBeNull()
    await pay()
    await confirm()
    expect(paid()).toEqual([['payment', M, '5.0000000', `USDC:${issuerOf('USDC', 'testnet')}`]])
  })

  // Breaks: an app asks for 5 XLM, the wallet lists USDC first, and 5 USDC are signed.
  it.each(['testnet', 'mainnet'] as const)('is paid in XLM on %s when the app asked for XLM, whatever the wallet lists first', async (network) => {
    mockOn.name = network
    accounts[SHOP] = () => [xlm(), usdc()]
    const request = { type: 'pay', id: 'request-0002', to: M, amount: '5', asset: 'XLM', reference: 'order8' } as const
    await openSend(sendPathFor(request, issuerOf('USDC', network)!))
    expect(field(/^Amount in XLM/).value).toBe('5')
    // There is no other asset to choose.
    expect(screen.queryByRole('button', { name: /^Pay with/ })).toBeNull()
    await pay()
    await confirm()
    expect(paid()).toEqual([['payment', M, '5.0000000', 'native']])
  })

  it('opens on XLM when the link names it, and stays on what the person picks after that', async () => {
    await openSend(`/send?to=${M}&amount=5&asset=XLM`)
    expect(screen.getByLabelText(/^Amount in XLM/)).toBeTruthy()
    await act(async () => { fireEvent.click(button(/^Pay with/)) })
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /USDC/ })) })
    expect(screen.getByLabelText(/^Amount in USDC/)).toBeTruthy()
  })

  it('is not said to be what the app asked for when the amount was changed', async () => {
    const request = { type: 'pay', id: 'request-0003', to: M, amount: '5', asset: 'XLM', reference: 'order9' } as const
    writePending({ appId: 'santa', origin: 'https://santadrop.xyz', request })
    await openSend(sendPathFor(request, issuerOf('USDC', 'testnet')!))
    await pay()
    expect(text()).not.toContain('This is not the payment')
    await act(async () => { fireEvent.click(button('Edit')) })
    await type(field(/^Amount in/), '4')
    await pay()
    expect(text()).toContain('This is not the payment that Santa asked for. That is 5 XLM to')
  })

  // Breaks: the check shows a fee that is not signed, or the payment is refused for the network's own fee.
  it.each([
    ['20.0200000', '18', ['0.5 XLM', '0.02 XLM'], 2],
    // One hundredth less: the account cannot cover the network's bid for a second operation.
    ['20.0100000', '18', [null, '0.01 XLM'], 1],
  ])('shows Veil’s fee only when %s XLM cover it with the network’s own', async (balance, amount, [fee, bid], operations) => {
    mockOn.name = 'mainnet'
    accounts[spending.publicKey()] = () => [xlm(balance)]
    accounts[FRIEND] = () => [xlm()]
    ;(fetchPlatformFee as jest.Mock).mockResolvedValue({ amount: '0.5', assetCode: 'XLM', assetIssuer: null, destination: FRIEND })
    await openSend()
    await type(field(/^Amount in/), amount)
    await type(to(), M)
    await pay()
    expect(screen.queryByText('Veil\'s fee')?.nextElementSibling?.textContent ?? null).toBe(fee)
    expect(row('Network fee')).toBe(bid)
    await confirm()
    expect(paid()).toHaveLength(operations!)
    expect(horizon.submitTransaction.mock.calls[0][0].fee).toBe(String(operations! * 100_000))
  })

  it('takes no fee in real USDC for a payment in another asset of that name', async () => {
    mockOn.name = 'mainnet'
    const other = { ...usdc(), asset_issuer: FRIEND }
    accounts[spending.publicKey()] = () => [other, usdc(), xlm()]
    accounts[SHOP] = () => [other, xlm()]
    ;(fetchPlatformFee as jest.Mock).mockResolvedValue({ amount: '0.1', assetCode: 'USDC', assetIssuer: issuerOf('USDC', 'mainnet'), destination: SHOP })
    await openSend()
    await type(field(/^Amount in/), '5')
    await type(to(), M)
    await pay()
    expect(screen.queryByText('Veil\'s fee')).toBeNull()
    await confirm()
    expect(paid()).toEqual([['payment', M, '5.0000000', `USDC:${FRIEND}`]])
  })

  it.each([['without its last letter', () => M.slice(0, -1)], ['with a space in it', () => `${M.slice(0, 20)} ${M.slice(20)}`], ['in small letters', () => M.toLowerCase()]])('is said not to be right when it is pasted %s, and not while it is typed', async (_, part) => {
    await openSend()
    await type(to(), part())
    expect(text()).not.toContain('This address is not right')
    await type(to(), '')
    await act(async () => { fireEvent.paste(to()) })
    await type(to(), part())
    expect(text()).toContain('This address is not right. Copy the whole of it again.')
    await type(to(), M)
    expect(text()).not.toContain('This address is not right')
  })

  it('says on which network it is paid', async () => {
    mockOn.name = 'mainnet'
    await openSend()
    await type(to(), M)
    await waitFor(() => expect(text()).toMatch(/It pays the account \S+, on mainnet\. You need no memo/))
  })

  // Breaks: "Reading your balance" for ever, with nothing to press.
  it('says that the balance could not be read when no answer ever comes', async () => {
    jest.useFakeTimers()
    try {
      horizon.loadAccount.mockImplementation(() => new Promise(() => {}))
      window.history.replaceState(null, '', '/send')
      await act(async () => { render(<SendPage />) })
      await act(async () => { await jest.advanceTimersByTimeAsync(10_100) })
      expect(text()).toContain('Veil could not read your balances just now')
      expect(button('Try again')).toBeTruthy()
    } finally {
      jest.useRealTimers()
    }
  })

  it('may have gone through when Stellar does not say, and is not offered again', async () => {
    horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
    await openSend(`/send?to=${M}&amount=5`)
    await inXlm()
    await pay()
    await act(async () => { fireEvent.click(button('Confirm & sign')) })
    await screen.findByRole('heading', { name: 'Sent, not confirmed yet' }, { timeout: 3_000 })
    cleanup()
    horizon.submitTransaction.mockClear()
    await openSend(`/send?to=${M}&amount=5`)
    await inXlm()
    expect(text()).toContain('You sent 5 XLM to this address a moment ago, and it is not confirmed yet.')
    expect(button(/^Review/).disabled).toBe(true)
    // Another number is another payment.
    await type(to(), encodeSpendingAddress(SHOP, '7'))
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
  })

  // Breaks: the order was paid, the app hears that it was cancelled, and asks for it again.
  it('is told to the app that asked when the answer was lost and it is found later', async () => {
    const opener = { postMessage: jest.fn(), closed: false }
    Object.defineProperty(window, 'opener', { configurable: true, value: opener })
    const told = () => opener.postMessage.mock.calls.map(([message]) => message).filter((message) => message.kind === 'result')
    horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
    const request = { type: 'pay', id: 'request-0004', to: M, amount: '5', asset: 'XLM', reference: 'order10' } as const
    writePending({ appId: 'santa', origin: 'https://santadrop.xyz', request })
    await openSend(sendPathFor(request, issuerOf('USDC', 'testnet')!))
    await pay()
    await act(async () => { fireEvent.click(button('Confirm & sign')) })
    await screen.findByRole('heading', { name: 'Sent, not confirmed yet' }, { timeout: 3_000 })
    expect(told()).toEqual([])
    const hash = horizon.submitTransaction.mock.calls[0][0].hash().toString('hex')
    await act(async () => { settlePaid(hash, 'landed') })
    await screen.findByRole('heading', { name: 'Sent' })
    expect(told()).toEqual([expect.objectContaining({ id: request.id, result: expect.objectContaining({ ok: true, type: 'pay', hash, reference: 'order10', from: spending.publicKey() }) })])
    Object.defineProperty(window, 'opener', { configurable: true, value: null })
  })

  // Breaks: the passkey is asked for a payment that Stellar refuses for its fee.
  it('is not signed in USDC when there is no XLM free for the fee, and it is said how much there is', async () => {
    mockOn.name = 'mainnet'
    accounts[SHOP] = () => [xlm(), usdc()]
    accounts[spending.publicKey()] = () => [usdc(), xlm('1.5050000')]
    await openSend()
    await type(field(/^Amount in USDC/), '5')
    await type(to(), M)
    await waitFor(() => expect(text()).toContain('You need 0.01 XLM for the network fee, and your spending account has 0.005 XLM free. Add some XLM to it first.'))
    expect(button(/^Review/).disabled).toBe(true)
    cleanup()
    accounts[spending.publicKey()] = () => [usdc(), xlm('1.5100000')]
    await openSend()
    await type(field(/^Amount in USDC/), '5')
    await type(to(), M)
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
    expect(text()).not.toContain('for the network fee')
  })
})

describe('a pay link of one', () => {
  const link = (network: string, more: string) => `https://app.useveilapp.xyz/pay/${M}?n=${network}&${more}`

  it('fills in the address, the asset and the amount, and is paid with its number', async () => {
    await openSend()
    await type(to(), link('testnet', 'asset=XLM&amount=5&for=Invoice+104'))
    expect(to().value).toBe(M)
    await waitFor(() => expect(text()).toContain('This is a deposit address: an account’s address with a number in it, so that they know who paid.'))
    await pay()
    expect(screen.getByText('Invoice 104').tagName).toBe('Q')
    await confirm()
    expect(paid()).toEqual([['payment', M, '5.0000000', 'native']])
    expect(screen.getByRole('link', { name: /See it on the pay page/ }).getAttribute('href')).toContain(`/pay/${M}?n=testnet`)
  })

  it('is refused on mainnet to everybody, and in the trial takes at most 10 at a time, while the bare address takes any amount', async () => {
    mockOn.name = 'mainnet'
    await openSend()
    await type(to(), link('mainnet', 'asset=XLM&amount=5'))
    expect(to().value).toBe('')
    expect(text()).toContain('Deposit addresses work on the test network for now')
    readDepositsTry('?try=mainnet')
    await type(to(), link('mainnet', 'asset=XLM&amount=11'))
    expect(to().value).toBe(M)
    await waitFor(() => expect(text()).toContain('Veil pays at most 10 at a time.'))
    expect(button(/^Review/).disabled).toBe(true)
    await type(field(/^Amount in/), '10')
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
    // The bare address is anybody's, and has no such limit.
    await type(to(), FRIEND)
    await type(to(), M)
    await type(field(/^Amount in/), '11')
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
  })
})
