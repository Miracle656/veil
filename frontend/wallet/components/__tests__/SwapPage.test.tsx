/** Swap on mainnet: what can be paid, and the receipt. Nothing here reaches a network. */
process.env.NEXT_PUBLIC_WRAITH_URL = 'https://fees.invalid'
localStorage.setItem('veil_network', 'mainnet')
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Account, type Asset, Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: async () => undefined }))
const mockHorizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn(), strictSendPaths: jest.fn(), transactions: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => mockHorizon) } }
})

import SwapPage from '../../app/swap/page'
import { getUsdcIssuer } from '../../lib/network'
import { walletSession } from '../../lib/walletStorage'

const me = Keypair.random()
const isUsdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: getUsdcIssuer() }
const usdc = (balance: string) => ({ ...isUsdc, balance })
const xlm = (balance: string) => ({ asset_type: 'native', balance, selling_liabilities: '0', buying_liabilities: '0' })
const holding = (...balances: unknown[]) => ({ balances, subentry_count: balances.length - 1, num_sponsoring: 0, num_sponsored: 0 })
/** What the ledger answers when it is asked for the account, and for what a swap did. */
let [account, operations]: { status: number; body?: unknown }[] = []
/** Holds back what the ledger says of the account. */
let slow: Promise<void> | null

beforeEach(() => {
  jest.clearAllMocks()
  for (const key of Object.keys(localStorage)) if (key !== 'veil_network') localStorage.removeItem(key)
  sessionStorage.clear()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  slow = null
  account = { status: 200, body: holding(usdc('64.25'), xlm('41.5')) }
  operations = { status: 200, body: { _embedded: { records: [{ type: 'path_payment_strict_send', to: me.publicKey(), ...isUsdc, amount: '1.9984321', transaction: { fee_charged: '100' } }] } } }
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', me.secret())
  globalThis.fetch = jest.fn(async (asked: unknown) => {
    const url = String(asked)
    if (slow && url.includes('/accounts/')) await slow
    const { status, body = {} } = url.includes('/operations') ? operations : url.includes('/accounts/') ? account : { status: 200 }
    return { ok: status === 200, status, json: async () => body }
  }) as unknown as typeof fetch
  mockHorizon.loadAccount.mockImplementation(async () => Object.assign(new Account(me.publicKey(), '1'), account.body))
  mockHorizon.submitTransaction.mockImplementation(async (tx: { hash(): Buffer }) => ({ hash: tx.hash().toString('hex') }))
  mockHorizon.strictSendPaths.mockReturnValue({ call: async () => ({ records: [{ ...isUsdc, destination_amount: '2.0000000', destination_asset_type: isUsdc.asset_type, destination_asset_code: 'USDC', destination_asset_issuer: isUsdc.asset_issuer, path: [] }] }) })
})
afterEach(() => { cleanup(); jest.restoreAllMocks() })

const button = (name: RegExp | string) => screen.getByRole('button', { name }) as HTMLButtonElement
const amount = () => screen.getByLabelText('You pay') as HTMLInputElement
const type = (typed: string) => fireEvent.change(amount(), { target: { value: typed } })
async function open(asked = '') {
  window.history.replaceState(null, '', `/swap${asked}`)
  render(<SwapPage />)
  await screen.findByText(/available$/)
}
const wait = { timeout: 4_000 }
/** What stands under the amount: at its left who issued the coin and what stays behind, at its right what is free. */
const line = () => [...screen.getByText(/available$/).parentElement!.children].map((part) => part.textContent)

describe('what can be paid', () => {
  it('Max leaves the XLM that the fee takes, and some for the fees of the next swaps', async () => {
    await open()
    fireEvent.click(button('The most you can swap'))
    // 41.5, less 1.5 that stays in the account, one bid of 0.01 and 0.1 for the next ones.
    expect(amount().value).toBe('39.89')
    fireEvent.click(button('50% of the most you can swap'))
    expect(amount().value).toBe('19.945')
  })

  it('and what Stellar keeps aside for a coin that is new', async () => {
    account.body = holding(xlm('41.5'))
    await open()
    fireEvent.click(button('The most you can swap'))
    // 41.5, less 1 that stays, 0.5 for the coin, two bids and 0.1 for the next ones.
    expect(amount().value).toBe('39.88')
  })

  it('Max leaves what an open offer holds', async () => {
    account.body = holding({ ...usdc('16.6884183'), selling_liabilities: '4.0000000' }, xlm('41.5'))
    await open('?from=USDC')
    expect(line()).toEqual(['Circle, GA5Z…KZVN. 4 stays behind', '12.6884 USDC available'])
    fireEvent.click(button('The most you can swap'))
    expect(amount().value).toBe('12.6884183')
  })

  it('says how much is free, and how much of XLM is not', async () => {
    await open()
    expect(line()).toEqual(['1.61 stays behind', '39.89 XLM available'])
    fireEvent.click(within(screen.getByRole('region', { name: 'What you have' })).getByRole('button', { name: /USDC/ }))
    expect(line()).toEqual(['Circle, GA5Z…KZVN', '64.25 USDC available'])
  })

  it('takes the sum that it says is free', async () => {
    account.body = holding(usdc('64.2499999'), xlm('41.5'))
    await open('?from=USDC')
    expect(line()[1]).toBe('64.2499 USDC available')
    type('64.2499')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says how much the most is when more is typed, and goes no further', async () => {
    await open('?from=USDC&to=XLM')
    type('64,3')
    expect(amount().value).toBe('64,3')
    expect(screen.getByRole('alert').textContent).toBe('That is more than you can swap. The most is 64.25 USDC.')
    type('64.25')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['?from=XLM', [usdc('64.25'), xlm('1.505')], 'You have 1.505 XLM, but Stellar keeps 1.5 of it aside for your account, so there is nothing to swap. Add some XLM first.'],
    ['?from=XLM', [usdc('64.25'), xlm('1.5')], 'You have 1.5 XLM, but Stellar keeps all of it aside for your account, so there is nothing to swap. Add some XLM first.'],
    ['?from=XLM', [xlm('1.6')], 'You have 1.6 XLM, but Stellar keeps 1 of it aside for your account and 0.5 for holding USDC, so there is nothing to swap. Add some XLM first.'],
    ['?from=USDC&to=USDT0', [usdc('64.25'), xlm('1.8')], 'A swap needs 0.52 XLM for the network fee and for holding USDT0. You have 1.8 XLM, but 1.5 of it has to stay in your account. Add some XLM first.'],
    ['?from=USDC&to=XLM', [usdc('64.25'), xlm('1.5')], 'A swap needs 0.01 XLM for the network fee. You have 1.5 XLM, but all of it has to stay in your account. Add some XLM first.'],
    ['?from=USDC&to=XLM', [{ ...usdc('4'), selling_liabilities: '4.0000000' }, xlm('41.5')], 'You have 4 USDC, but all of it is held by your open offers, so there is nothing to swap.'],
    ['?from=USDC&to=XLM', [usdc('0.0000000'), xlm('41.5')], 'You have no USDC to swap. Choose another coin, or add some first.'],
  ])('says why nothing can be swapped, in the figures of the account: %s', async (link, balances, why) => {
    account.body = holding(...balances)
    await open(link)
    type('0.4')
    expect(screen.getByRole('alert').textContent).toBe(why)
    expect(button('The most you can swap').disabled).toBe(why.startsWith('You have'))
  })

  it('says that the fee needs XLM before the passkey is asked for', async () => {
    account.body = holding(usdc('64.25'), xlm('1.505'))
    await open('?from=USDC&to=XLM')
    expect(screen.getByRole('alert').textContent).toBe('A swap needs 0.01 XLM for the network fee. You have 1.505 XLM, but 1.5 of it has to stay in your account. Add some XLM first.')
    mockHorizon.strictSendPaths.mockReturnValue({ call: async () => ({ records: [{ destination_amount: '43.1000000', destination_asset_type: 'native', path: [] }] }) })
    type('5')
    await waitFor(() => expect(screen.getByLabelText('Amount you receive').textContent).toMatch(/^43.1/), wait)
    expect(button('Review swap').disabled).toBe(true)
  })

  it.each([['abc'], ['1,000'], ['1e5'], ['0.00000001']])('asks for numbers when %j is typed, and marks the field with it', async (typed) => {
    await open()
    type(typed)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Write the amount in numbers, like 12.5 or 12,5, with at most 7 decimals.')
    expect(amount().getAttribute('aria-describedby')).toBe(alert.id)
    expect(amount().getAttribute('aria-invalid')).toBe('true')
    type('')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect([amount().getAttribute('aria-describedby'), amount().getAttribute('aria-invalid')]).toEqual([null, null])
  })
})

it.each([['an amount that is no number', '1 000'], ['an account that could not be read', '10']])('says nothing of a price that nobody was asked for: %s', async (which, typed) => {
  if (which.startsWith('an account')) account.status = 503
  render(<SwapPage />)
  await screen.findByText(which.startsWith('an account') ? /could not read/ : /available$/)
  type(typed)
  await act(async () => { await new Promise((done) => setTimeout(done, 700)) })
  expect(mockHorizon.strictSendPaths).not.toHaveBeenCalled()
  expect(document.querySelector('form')!.textContent).toMatch(/PriceNever less than/)
})

it('each control says what it does, and a coin is called a coin', async () => {
  await open()
  fireEvent.click(button('Paying with XLM. Change coin'))
  expect(screen.getByRole('listbox', { name: 'Coin to pay with' })).toBeTruthy()
  fireEvent.click(button('Receiving USDC. Change coin'))
  expect(screen.getByRole('listbox', { name: 'Coin to receive' })).toBeTruthy()
  expect(button('Pay with USDC and get XLM instead').title).toBe('')
  expect(button('25% of the most you can swap').textContent).toBe('25%')
  expect(button('The most you can swap').textContent).toBe('Max')
  expect(document.querySelector('form')!.textContent).toContain('Never less than0.5% below the price now')
  fireEvent.click(button('Change how far the price may drop'))
  expect(button('Close').getAttribute('aria-expanded')).toBe('true')
  const named = [...document.querySelectorAll('[aria-label], [title]')].map((part) => part.getAttribute('aria-label') ?? part.getAttribute('title'))
  expect([document.body.textContent, ...named].join(' ')).not.toMatch(/token|asset|slippage/i)
})

describe('the check', () => {
  const once = 'The fees come on top, in XLM. If the price drops more than 0.5% before the swap goes through, only the network fee is spent.'

  it.each([
    ['held already', [usdc('64.25'), xlm('41.5')], once],
    ['new', [xlm('41.5')], `${once} Stellar keeps 0.5 XLM aside until you remove USDC under Assets.`],
  ])('of a coin that is %s: says in one short text what it costs', async (_, balances, text) => {
    account.body = holding(...balances)
    await open()
    type('10')
    await waitFor(() => expect(button('Review swap').disabled).toBe(false), wait)
    fireEvent.click(button('Review swap'))
    const check = screen.getByRole('heading', { name: /^Check it/ }).closest('section')!
    expect(check.querySelector('.veil-text')!.textContent).toBe(text)
    expect(check.textContent).toContain('Swapped onStellar’s own exchange')
  })
})

describe('the two coins', () => {
  const picked = () => [button(/^Paying with/), button(/^Receiving/)].map((chip) => chip.textContent)

  it('change places when the one of the other side is chosen', async () => {
    await open()
    expect(picked()).toEqual(['XLM', 'USDC'])
    fireEvent.click(button(/^Paying with/))
    fireEvent.click(screen.getByRole('option', { name: /USDC/ }))
    expect(picked()).toEqual(['USDC', 'XLM'])
    fireEvent.click(button(/^Receiving/))
    fireEvent.click(screen.getByRole('option', { name: /USDC/ }))
    expect(picked()).toEqual(['XLM', 'USDC'])
  })

  it.each([
    ['?from=XLM&to=USDC&amount=10', ['XLM', 'USDC'], '10'],
    // What the button on the page of USDC opens.
    ['?from=USDC', ['USDC', 'XLM'], ''],
    ['?to=XLM&amount=10', ['USDC', 'XLM'], '10'],
    ['?from=XLM&to=XLM&amount=3', ['XLM', 'USDC'], '3'],
  ])('are the ones that a link names, and never one twice: %s', async (link, pair, typed) => {
    await open(link)
    expect(picked()).toEqual(pair)
    expect(amount().value).toBe(typed)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['?from=USDC&to=XLM&amount=10', 'You have no USDC to swap.'],
    ['?from=AQUA&to=USDC&amount=10', 'You have no AQUA to swap.'],
    ['?from=XLM&to=EURC&amount=10', 'EURC cannot be bought here.'],
  ])('a link that names one which cannot be used brings no amount, and it is said why: %s', async (link, why) => {
    account.body = holding(xlm('41.5'))
    await open(link)
    expect(picked()).toEqual(['XLM', 'USDC'])
    expect(amount().value).toBe('')
    expect(screen.getByRole('alert').textContent).toBe(why)
    type('5')
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(button('Review swap').disabled).toBe(false), wait)
  })

  it('are XLM and USDC for somebody without USDC who comes from its page', async () => {
    account.body = holding(xlm('41.5'))
    await open('?from=USDC')
    expect(picked()).toEqual(['XLM', 'USDC'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([[['USDC', 'XLM'], [usdc('64.25'), xlm('41.5')]], [['XLM', 'USDC'], [xlm('41.5')]]])('are %j when XLM was picked before it was known what there is', async (pair, balances) => {
    let answer = () => {}
    slow = new Promise((done) => { answer = done })
    account.body = holding(...balances)
    render(<SwapPage />)
    fireEvent.click(button(/^Receiving/))
    fireEvent.click(screen.getByRole('option', { name: /XLM/ }))
    expect(screen.getByRole('heading', { level: 1, name: 'Swap USDC for XLM' })).toBeTruthy()
    await act(async () => answer())
    await screen.findByText(/available$/)
    expect(picked()).toEqual(pair)
  })

  it('XLM cannot be picked when there is nothing else to pay with, and its place says so', async () => {
    account.body = holding(xlm('41.5'))
    await open()
    fireEvent.click(button(/^Receiving/))
    const option = screen.getByRole('option', { name: /XLM/ })
    expect(option.textContent).toContain('You have no other coin to swap for it')
    fireEvent.click(option)
    expect(picked()).toEqual(['XLM', 'USDC'])
  })

  it('pays with a coin that is pressed in the list of what one has', async () => {
    await open()
    fireEvent.click(within(screen.getByRole('region', { name: 'What you have' })).getByRole('button', { name: /USDC/ }))
    expect(picked()).toEqual(['USDC', 'XLM'])
    expect(document.activeElement).toBe(amount())
  })

  it('lists a coin that has the name of a known one, and does not take it', async () => {
    account.body = holding({ ...usdc('9'), asset_issuer: Keypair.random().publicKey() }, xlm('41.5'))
    await open()
    const has = within(screen.getByRole('region', { name: 'What you have' }))
    expect(has.getByText('Not the USDC that Veil knows, so it can’t be swapped')).toBeTruthy()
    expect(has.queryByRole('button', { name: /USDC/ })).toBeNull()
  })
})

describe('the account', () => {
  it('has nothing in it yet: says where money comes from', async () => {
    account = { status: 404 }
    render(<SwapPage />)
    expect((await screen.findByRole('link', { name: 'Add some money' })).getAttribute('href')).toBe('/receive')
    expect(button('The most you can swap').disabled).toBe(true)
  })

  it.each([['', 'XLM', 'USDC'], ['?to=XLM', 'USDC', 'XLM'], ['?from=EURC&to=USDC', 'EURC', 'USDC']])('has nothing in it yet: what is typed has a price all the same, and cannot be reviewed: %s', async (link, paid, bought) => {
    account = { status: 404 }
    mockHorizon.strictSendPaths.mockImplementation((_paid: Asset, _sent: string, [to]: Asset[]) => ({
      call: async () => ({ records: [{ destination_amount: '2.0000000', destination_asset_type: to.isNative() ? 'native' : isUsdc.asset_type, ...(!to.isNative() && { destination_asset_code: to.getCode(), destination_asset_issuer: to.getIssuer() }), path: [] }] }),
    }))
    window.history.replaceState(null, '', `/swap${link}`)
    render(<SwapPage />)
    await screen.findByRole('link', { name: 'Add some money' })
    type('10')
    await waitFor(() => expect(document.body.textContent).toContain(`Price1 ${paid} is 0.2 ${bought}`), wait)
    expect(mockHorizon.strictSendPaths.mock.calls.map(([coin]) => coin.getCode())).toEqual([paid])
    expect(button('Review swap').disabled).toBe(true)
  })

  it('is read before anything can be reviewed', async () => {
    let answer = () => {}
    slow = new Promise((done) => { answer = done })
    window.history.replaceState(null, '', '/swap?from=XLM&to=USDC&amount=10')
    render(<SwapPage />)
    await waitFor(() => expect(screen.getByLabelText('Amount you receive').textContent).toMatch(/^2/), wait)
    expect(button('Review swap').disabled).toBe(true)
    await act(async () => answer())
    await waitFor(() => expect(button('Review swap').disabled).toBe(false))
  })

  it.each([
    ['at all', () => new Promise(() => {})],
    ['to its end', async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })],
  ])('that nobody answers about %s is not waited for without an end', async (_, answers) => {
    globalThis.fetch = jest.fn(answers) as unknown as typeof fetch
    jest.useFakeTimers()
    try {
      render(<SwapPage />)
      await act(async () => { await jest.advanceTimersByTimeAsync(11_000) })
      expect(screen.getByRole('alert').textContent).toBe('Veil could not read what you have. Try again')
    } finally {
      jest.useRealTimers()
    }
  })

  it('could not be read: is read again when asked', async () => {
    account.status = 503
    render(<SwapPage />)
    expect((await screen.findByRole('alert')).textContent).toContain('Veil could not read what you have.')
    account.status = 200
    fireEvent.click(button('Try again'))
    // The button goes away, so the keyboard is taken to the amount.
    expect(document.activeElement).toBe(amount())
    expect(await screen.findByText((_, part) => part?.textContent === '39.89 XLM available')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the receipt', () => {
  async function swap() {
    await open()
    type('10')
    await waitFor(() => expect(button('Review swap').disabled).toBe(false), wait)
    fireEvent.click(button('Review swap'))
    await waitFor(() => expect(button('Swap with your passkey').disabled).toBe(false))
    account.body = holding(usdc('66.2484321'), xlm('31.49999'))
    await act(async () => { fireEvent.click(button('Swap with your passkey')) })
  }

  it('says what the ledger says that it gave and cost, and what is there now', async () => {
    await swap()
    const said = (await screen.findByRole('heading', { name: 'You got' })).closest('section')!
    await waitFor(() => expect(said.textContent).toContain('1.9984321 USDC'))
    expect(said.textContent).toContain('You paid10 XLM')
    expect(said.textContent).toContain('1 XLM was 0.1998 USDC')
    expect(said.textContent).toContain('Network fee0.00001 XLM')
    expect(await within(screen.getByRole('region', { name: 'What you have now' })).findByText('66.2484')).toBeTruthy()
    fireEvent.click(button('Swap again'))
    expect(amount().value).toBe('')
    expect(button(/^Paying with/).textContent).toBe('XLM')
  })

  it('is done all the same when the ledger cannot say what it gave', async () => {
    operations = { status: 200, body: {} }
    await swap()
    const said = (await screen.findByRole('heading', { name: 'It went through' })).closest('section')!
    expect(said.textContent).toContain('It is about 2 USDC, and never less than 1.99 USDC.')
    expect(within(said).getByRole('link', { name: /ledger/ })).toBeTruthy()
  })
})
