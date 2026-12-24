/**
 * Deposit addresses on the spending account (M…): on testnet for a wallet that this
 * website cannot move money out of, and on mainnet for everybody in the trial. The
 * owner's page, the pay page and Receive, all real, behind a stand-in for Horizon
 * and the RPC. Each test here is money that would land where nobody can use it.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrice: async () => null }))
const mockSetup = { is: 'android-app' }
const mockAsked = jest.fn()
jest.mock('../../lib/walletDeployment', () => ({
  ...jest.requireActual('../../lib/walletDeployment'),
  getWalletSetup: async () => (mockAsked(), mockSetup.is),
}))
jest.mock('qrcode.react', () => {
  const Qr = ({ value }: { value: string }) => jest.requireActual('react').createElement('i', { 'data-qr': value })
  return { QRCodeCanvas: Qr, QRCodeSVG: Qr }
})
const mockOn: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS[mockOn.name], getNetworkName: () => mockOn.name }
})

import DepositAddressesPage from '../../app/receive/addresses/page'
import ReceivePage from '../../app/receive/page'
import { depositAddresses, depositAssets, makeDepositAddress, payLink, type DepositAddress } from '../../lib/depositAddresses'
import { CANNOT_PAY } from '../../lib/depositPayee'
import { forgetDeposits } from '../../lib/depositsKept'
import { readDepositsTry } from '../../lib/depositsOpen'
import { NETWORKS } from '../../lib/network'
import { decodeSpendingAddress } from '../../lib/spendingAddress'
import { spendingKeyKindSlot, walletLocal, walletSession } from '../../lib/walletStorage'
import { rpcAnswer } from '../../lib/__tests__/fixtures/depositEvents'
import { horizonAnswer, horizonPayment, newHorizon, type Horizon } from '../../lib/__tests__/fixtures/horizonPayments'
import { PayScreen } from '../deposit/pay/PayScreen'

const spending = Keypair.random()
const ME = spending.publicKey()
const PAYER = Keypair.random().publicKey()
const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1))
const PHONE = 'What comes in here can only be moved with the Veil app on your phone.'
const xlm = { asset_type: 'native', balance: '50.0000000', buying_liabilities: '0.0000000' }
const line = (code: 'USDC' | 'EURC') => {
  const [asset_code, asset_issuer] = depositAssets(mockOn.name).find((one) => one.code === code)!.event.split(':')
  return { asset_type: 'credit_alphanum4', asset_code, asset_issuer, balance: '0.0000000', limit: '922337203685.4775807', buying_liabilities: '0.0000000', is_authorized: true }
}

let horizon: Horizon
beforeEach(() => {
  mockOn.name = 'testnet'
  mockSetup.is = 'android-app'
  mockAsked.mockClear()
  horizon = newHorizon([xlm])
  forgetDeposits()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('veil_signer_secret', spending.secret())
  global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
    if (init?.body) {
      // Breaks: a page about one network asks the other.
      expect(url).toBe(NETWORKS[mockOn.name].rpcUrl)
      return rpcAnswer(init.body, [], 100)
    }
    expect(url.startsWith(NETWORKS[mockOn.name].horizonUrl)).toBe(true)
    return horizonAnswer(horizon, url)
  }) as unknown as typeof fetch
})
afterEach(() => { jest.useRealTimers() })

const onMainnet = () => {
  mockOn.name = 'mainnet'
  readDepositsTry('?try=mainnet')
}
const text = () => document.body.textContent!.replace(/ /g, ' ')
const open = () => act(async () => { render(<DepositAddressesPage />) })
const form = () => screen.findByRole('form', { name: 'Make your first address' }, { timeout: 3_000 })
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const has = (more: object = {}): DepositAddress => {
  const result = makeDepositAddress(WALLET, { name: 'Kemi', fromLedger: 90, account: ME, ...more })
  if (!result.ok) throw new Error(result.reason)
  return result.made
}

describe('the owner’s page', () => {
  it.each(['android-app', 'another-passkey', 'other-settings'])('makes an address on the spending account when the wallet is %s', async (setup) => {
    mockSetup.is = setup
    await open()
    await form()
    type(/Who or what/, 'Kemi')
    await press('Make address')
    await waitFor(() => expect(depositAddresses(WALLET)).toHaveLength(1))
    const [made] = depositAddresses(WALLET)
    expect(decodeSpendingAddress(made.address)).toMatchObject({ account: ME })
    expect(text()).toContain('The money lands in your spending account. You can use it at once.')
    expect(text()).toContain('Not every wallet or exchange can pay an address like this, so send the pay link: it says how.')
    expect(text()).not.toMatch(/first move it|7 days|once a week|muxed/i)
  })

  it('makes one on the contract, as before, when this website can move money out of that', async () => {
    mockSetup.is = 'this-website'
    await open()
    await form()
    type(/Who or what/, 'Kemi')
    await press('Make address')
    expect(depositAddresses(WALLET)).toMatchObject([{ kind: 'contract', on: WALLET }])
    expect(text()).toContain('first move it to your spending wallet on Home, with your passkey.')
  })

  // Breaks: Stellar is slow for a moment, and somebody gets an address whose money they can never move.
  it('makes none while Stellar does not say how the wallet is set up, says so, and asks again', async () => {
    jest.useFakeTimers()
    mockSetup.is = 'unknown'
    await open()
    await act(async () => void (await jest.advanceTimersByTimeAsync(10)))
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Stellar does not answer' })).toBeTruthy()
    mockSetup.is = 'android-app'
    const before = mockAsked.mock.calls.length
    await act(async () => void (await jest.advanceTimersByTimeAsync(4_100)))
    expect(mockAsked.mock.calls.length).toBe(before + 1)
    expect(screen.getByRole('form')).toBeTruthy()
  })

  it('says for each asset whether the account can take it, and where to add it', async () => {
    horizon.balances = [xlm, line('USDC')]
    await open()
    await form()
    expect(text()).toContain('Your spending account can take XLM and USDC now. A payment in EURC would be refused until you add it in Assets.')
    await press('EURC')
    expect(screen.getByRole('link', { name: 'Add EURC in Assets' }).getAttribute('href')).toBe('/assets?add=EURC&back=address')
    type(/Who or what/, 'Kemi')
    await press('Make address')
    expect((await screen.findByRole('alert')).textContent).toBe('Your spending account cannot hold EURC yet, so Stellar would refuse the payment.')
    expect(depositAddresses(WALLET)).toEqual([])
    await press('USDC')
    await press('Make address')
    await waitFor(() => expect(depositAddresses(WALLET)).toMatchObject([{ asset: 'USDC', on: ME }]))
  })

  // Breaks: what the account could take a while ago is believed.
  it('looks again as it makes one, and makes none without an answer', async () => {
    horizon.balances = [xlm, line('USDC')]
    await open()
    await form()
    type(/Who or what/, 'Kemi')
    await press('USDC')
    horizon.balances = [xlm]
    await press('Make address')
    expect((await screen.findByRole('alert')).textContent).toContain('cannot hold USDC yet')
    horizon.down = true
    await press('Make address')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Stellar did not answer just now'), { timeout: 5_000 })
    expect(depositAddresses(WALLET)).toEqual([])
  }, 10_000)

  it('makes none without the key of the account, and offers the passkey', async () => {
    sessionStorage.clear()
    walletSession.setItem('invisible_wallet_address', WALLET)
    await open()
    expect(await screen.findByRole('heading', { name: 'Open your spending account first' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Use my passkey' })).toBeTruthy()
    expect(screen.queryByRole('form')).toBeNull()
  })

  it.each([['testnet', 'Get test money'], ['mainnet', null]] as const)('makes none before the account is open on %s, and says how to open it', async (network, button) => {
    if (network === 'mainnet') onMainnet()
    horizon.balances = null
    await open()
    expect(await screen.findByRole('heading', { name: 'Your spending account is not open yet' })).toBeTruthy()
    expect(screen.queryByRole('form')).toBeNull()
    if (button) expect(screen.getByRole('button', { name: button })).toBeTruthy()
    else {
      expect(text()).toContain('Send it about 2 XLM')
      expect(text()).not.toMatch(/test (money|network)/i)
    }
  })

  // Breaks: the phone app sets the wallet up while the page stands open, and money goes where this website cannot move it.
  it('looks at the wallet again as it makes one on the contract, and changes to the spending account', async () => {
    mockSetup.is = 'not-set-up'
    await open()
    await form()
    type(/Who or what/, 'Kemi')
    mockSetup.is = 'android-app'
    await press('Make address')
    expect(depositAddresses(WALLET)).toEqual([])
    expect((await screen.findByRole('alert')).textContent).toContain('A new address now pays your spending account')
    await waitFor(() => expect(text()).toContain('Your spending account can take'))
    await press('Make address')
    await waitFor(() => expect(depositAddresses(WALLET)).toMatchObject([{ name: 'Kemi', kind: 'account', on: ME }]))
  })

  it('has what was typed again after an asset was added in Assets', async () => {
    has({ name: 'Ada' })
    const { unmount } = render(<DepositAddressesPage />)
    await press('New address')
    await screen.findByRole('form')
    type(/Who or what/, 'Kemi')
    await press('USDC')
    type(/How much USDC/, '12')
    const link = screen.getByRole('link', { name: 'Add USDC in Assets' })
    link.addEventListener('click', (event) => event.preventDefault())
    fireEvent.click(link)
    unmount()
    // It is on the form again, and not on the list.
    await open()
    await screen.findByRole('form')
    expect((screen.getByLabelText(/Who or what/) as HTMLInputElement).value).toBe('Kemi')
    expect((screen.getByLabelText(/How much USDC/) as HTMLInputElement).value).toBe('12')
  })

  it('says of an address on the contract where its money can be moved, and leaves it what it is', async () => {
    const old = has({ account: undefined, name: 'Ada' })
    has()
    await open()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Ada/ }).textContent).toContain(PHONE))
    expect(screen.getByRole('button', { name: /^Kemi/ }).textContent).not.toContain(PHONE)
    await press(/^Ada/)
    expect(text()).toContain(PHONE)
    expect(document.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(old.address)
    expect(depositAddresses(WALLET).find(({ name }) => name === 'Ada')).toEqual(old)
  })

  it('says when an address pays another spending account than the one that is here', async () => {
    has({ account: PAYER })
    await open()
    await press(/^Kemi/)
    expect(text()).toContain('This address pays another spending account')
    // Breaks: a list from a changed file gives out a stranger's account under a name that is known.
    expect(document.querySelector('[data-qr]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull()
    expect(document.querySelector('.veil-depo-open')!.textContent).not.toContain('You can use it at once.')
  })

  it('says which account a paid one came in to when that is not the one here, and never offers its address', async () => {
    const kemi = has({ account: PAYER, asset: 'XLM', amount: '5' })
    horizon.payments = [horizonPayment({ to: PAYER, from: ME, id: kemi.id, amount: '5.0000000', ledger: 95 })]
    await open()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Kemi/ }).textContent).toMatch(/5\sXLMPaid/))
    await press(/^Kemi/)
    expect(screen.getByRole('region', { name: 'Paid' }).textContent).toContain('It came in to another spending account')
    expect(screen.queryByRole('button', { name: /Show the address/ })).toBeNull()
    expect(document.querySelector('[data-qr]')).toBeNull()
  })

  it('shows who paid, how much is missing, and what is not known, without another’s money', async () => {
    const kemi = has({ asset: 'XLM', amount: '10' })
    horizon.payments = [
      horizonPayment({ to: ME, from: PAYER, id: kemi.id, amount: '4.0000000', ledger: 95 }),
      horizonPayment({ to: ME, from: PAYER, id: '5', amount: '2.0000000', ledger: 96 }),
      horizonPayment({ to: ME, from: PAYER, amount: '3.0000000', ledger: 97 }),
    ]
    await open()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Kemi/ }).textContent).toMatch(/4 XLMPart paid/))
    expect(screen.getByRole('region', { name: 'Paid to an address that is not on this list' }).textContent).toMatch(/2 XLM/)
    expect(text()).not.toMatch(/3 XLM/)
  })
})

describe('the owner’s page on mainnet', () => {
  beforeEach(onMainnet)

  // Breaks: an invoice that was paid with real money is paid once more from the link that is still there.
  it('shows a paid one as a receipt on Stellar’s main network, with nothing to pay it with', async () => {
    const kemi = has({ asset: 'XLM', amount: '2' })
    horizon.payments = [horizonPayment({ to: ME, from: PAYER, id: kemi.id, amount: '2.0000000', ledger: 95 })]
    await open()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Kemi/ }).textContent).toMatch(/2\sXLMPaid/))
    await press(/^Kemi/)
    const receipt = screen.getByRole('region', { name: 'Paid' })
    expect(receipt.textContent).toContain('It came in to your spending account.')
    expect(screen.getByRole('link', { name: 'Transaction' }).getAttribute('href')).toContain('/explorer/public/tx/')
    expect(document.body.innerHTML).not.toMatch(/M[A-Z2-7]{68}|data-qr/)
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull()
    await press('Show the address again')
    expect(document.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(kemi.address)
    expect(screen.getByRole('link', { name: 'Pay page' }).getAttribute('href')).toMatch(/\?n=mainnet/)
  })

  it.each(['this-website', 'not-set-up', 'android-app', 'another-passkey', 'other-settings', 'unknown'])('makes an address on the spending account when the wallet is %s', async (setup) => {
    mockSetup.is = setup
    await open()
    await form()
    type(/Who or what/, 'Kemi')
    await press('Make address')
    await waitFor(() => expect(depositAddresses(WALLET)).toMatchObject([{ kind: 'account', on: ME }]))
    const link = screen.getByRole('link', { name: 'Pay page' }).getAttribute('href')!
    expect(link).toMatch(/\/pay\/M[A-Z2-7]{68}\?n=mainnet/)
    expect(text()).toContain('Real money')
    expect(text()).not.toMatch(/test (money|network)|first move it/i)
  })
})

describe('the key of the account, where money is real', () => {
  beforeEach(onMainnet)
  const kind = (is: string) => {
    walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
    walletSession.setItem('veil_signer_secret', spending.secret())
    walletSession.setItem(spendingKeyKindSlot(), `${is} ${ME}`)
  }
  // Breaks: an address goes to customers for years, and with this browser's data the money that comes in is gone.
  it.each([['random', 'is kept only in this browser|may now be only in this tab'], ['legacy', 'is of an older kind'], ['prf-hkdf', 'is of an older kind']])('says so before an address is made, and on it, when the key is %s', async (is, words) => {
    kind(is)
    has()
    await open()
    await press(/^Kemi/)
    expect(text()).toMatch(new RegExp(words))
    await press('New address')
    expect(await screen.findByRole('form')).toBeTruthy()
    expect(screen.getByRole('form').textContent).toMatch(new RegExp(words))
  })

  it('says nothing of a key that the passkey makes again', async () => {
    kind('prf-raw')
    has()
    await open()
    await press(/^Kemi/)
    expect(text()).not.toMatch(/The key to your spending account/)
  })
})

describe('the pay page', () => {
  const pay = (made: DepositAddress) => {
    const url = new URL(payLink(made, 'https://veil.example'))
    return act(async () => { render(<PayScreen address={made.address} query={url.search.slice(1)} />) })
  }
  const noAddress = () => expect(document.body.innerHTML).not.toMatch(/M[A-Z2-7]{68}|data-qr|stellar tx/)

  it('shows the address, who can pay it, and a command for a plain payment', async () => {
    const made = has({ asset: 'XLM', amount: '2.5' })
    await pay(made)
    await screen.findByRole('heading', { name: 'Waiting for the payment' })
    expect(document.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(made.address)
    expect(document.querySelector('code')!.textContent).toBe(`stellar tx new payment --network testnet --source-account YOUR_KEY --destination ${made.address} --asset native --amount 25000000`)
    expect(text()).toContain('Stellar Lab, xBull and Albedo can pay an address like this. Another wallet or an exchange may refuse it.')
    expect(text()).not.toMatch(/7 days|version 30|muxed/i)
  })

  // Breaks: somebody is sent to an exchange that cannot pay what is asked for.
  it('names Kraken for real XLM alone', async () => {
    onMainnet()
    const { unmount } = render(<PayScreen address={has({ asset: 'XLM', amount: '1' }).address} query="n=mainnet&asset=XLM&amount=1" />)
    await screen.findByRole('heading', { name: 'Waiting for the payment' })
    expect(text()).toContain('and Kraken says that it sends XLM to one.')
    unmount()
    horizon.balances = [xlm, line('USDC')]
    render(<PayScreen address={has({ asset: 'USDC', amount: '1' }).address} query="n=mainnet&asset=USDC&amount=1" />)
    await screen.findByRole('heading', { name: 'Waiting for the payment' })
    expect(text()).not.toContain('Kraken')
  })

  it('names the issuer in the command, never the code alone', async () => {
    horizon.balances = [xlm, line('USDC')]
    await pay(has({ asset: 'USDC', amount: '1' }))
    await screen.findByRole('heading', { name: 'Waiting for the payment' })
    expect(document.querySelector('code')!.textContent).toContain(`--asset ${depositAssets('testnet')[1].event} `)
  })

  it.each([
    ['is not open', 'not-open', () => { horizon.balances = null }],
    ['cannot hold what is asked for', 'cannot-hold', () => { horizon.balances = [xlm] }],
  ] as const)('shows nothing to pay when the account %s, and asks again at a press', async (_, why, how) => {
    const made = has({ asset: 'USDC', amount: '1' })
    how()
    await pay(made)
    await screen.findByText(CANNOT_PAY[why])
    noAddress()
    expect(screen.queryByRole('link', { name: 'Pay with Veil' })).toBeNull()
    horizon.balances = [xlm, line('USDC')]
    await press('Try again')
    await screen.findByRole('heading', { name: 'Waiting for the payment' })
  })

  // Breaks: somebody opens the link once more after paying it, reads "Do not pay this address yet", and does not know what became of their money.
  it.each([['has closed', null], ['no longer holds the asset', [xlm]]] as const)('still says that it was paid when the account %s since', async (_, balances) => {
    const made = has({ asset: 'USDC', amount: '1' })
    const read = horizonAnswer
    horizon.payments = [horizonPayment({ to: ME, from: PAYER, id: made.id, asset: 'USDC', amount: '1.0000000', ledger: 95 })]
    const answers = global.fetch as unknown as (url: string, init?: object) => Promise<unknown>
    // A closed account keeps its history.
    global.fetch = jest.fn((url: string, init?: object) => (url.includes('/payments') || init ? answers(url, init) : read({ ...horizon, balances: balances as object[] | null }, url))) as unknown as typeof fetch
    await pay(made)
    await screen.findByRole('heading', { name: 'Paid' })
    expect(text()).not.toContain('Do not pay')
  })

  it('takes the rest when the account has room for that, and not for all of it once more', async () => {
    const made = has({ asset: 'USDC', amount: '100' })
    horizon.balances = [xlm, { ...line('USDC'), balance: '60.0000000', limit: '110.0000000' }]
    horizon.payments = [horizonPayment({ to: ME, from: PAYER, id: made.id, asset: 'USDC', amount: '60.0000000', ledger: 95 })]
    await pay(made)
    await screen.findByRole('heading', { name: 'Part paid' })
    expect(document.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(made.address)
  })

  it('says when it was paid, by its number alone', async () => {
    const made = has({ asset: 'XLM', amount: '5' })
    horizon.payments = [horizonPayment({ to: ME, from: PAYER, id: '9', ledger: 95 })]
    await pay(made)
    await screen.findByRole('heading', { name: 'Waiting for the payment' })
    horizon.payments.push(horizonPayment({ to: ME, from: PAYER, id: made.id, ledger: 97 }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Paid' })).toBeTruthy(), { timeout: 4_000 })
  }, 10_000)
})

describe('Receive on testnet', () => {
  const receive = () => act(async () => { render(<ReceivePage />) })

  // Breaks: money is sent to a contract, and its owner can only reach it on a phone.
  it('gives out no contract address for a wallet that the Android app set up', async () => {
    await receive()
    await screen.findByText(/^This wallet was set up by the Android app/)
    expect(screen.queryByRole('button', { name: 'Copy contract address' })).toBeNull()
    expect(document.body.innerHTML).not.toContain(WALLET)
    expect(text()).toContain(ME.slice(0, 4))
  })

  it.each(['this-website', 'not-set-up'])('gives it out as before when the wallet is %s', async (setup) => {
    mockSetup.is = setup
    await receive()
    expect(await screen.findByRole('button', { name: 'Copy contract address' })).toBeTruthy()
  })
})
