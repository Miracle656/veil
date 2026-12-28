/** Swap on mainnet: what the page says and shows once a swap was sent, refused or left without an answer. Nothing here reaches a network. */
process.env.NEXT_PUBLIC_WRAITH_URL = 'https://fees.invalid'
localStorage.setItem('veil_network', 'mainnet')
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Account, Asset, Keypair } from '@stellar/stellar-sdk'

const mockPush = jest.fn()
jest.mock('next/navigation', () => {
  const router = { push: (to: string) => mockPush(to), replace: jest.fn() }
  return { useRouter: () => router }
})
const mockPasskey = jest.fn()
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: () => mockPasskey() }))
const mockHorizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn(), strictSendPaths: jest.fn(), transactions: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => mockHorizon) } }
})

import SwapPage from '../../app/swap/page'
import { getUsdcIssuer } from '../../lib/network'
import { PasskeyCeremonyError } from '../../lib/passkeyOutcome'
import { keepTrade, sentTrade } from '../../lib/unconfirmed'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const me = Keypair.random()
const EURC = 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2'
const HASH = 'ab'.repeat(32)
const issued = (asset_code: string, asset_issuer: string, balance: string) => ({ asset_type: 'credit_alphanum4', asset_code, asset_issuer, balance })
const holding = (xlm: string, usdc: string, eurc = '18.4') => ({
  balances: [issued('USDC', getUsdcIssuer(), usdc), issued('EURC', EURC, eurc), { asset_type: 'native', balance: xlm, selling_liabilities: '0', buying_liabilities: '0' }],
  subentry_count: 2, num_sponsoring: 0, num_sponsored: 0,
})
/** What the ledger holds, how it answers when it is asked, and what a node says of a transaction. */
let [account, status, node] = [holding('41.5', '64.25'), 200, 'NOT_FOUND']
/** Holds back what the ledger says that a swap gave, or what it says of the account. */
let [receipt, reading]: (Promise<void> | null)[] = []
/** What the ledger says that a swap gave. Null: it says nothing. */
let got: string | null

beforeEach(() => {
  jest.clearAllMocks()
  for (const key of Object.keys(localStorage)) if (key !== 'veil_network') localStorage.removeItem(key)
  sessionStorage.clear()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  ;[account, status, node] = [holding('41.5', '64.25'), 200, 'NOT_FOUND']
  ;[receipt, reading, got] = [null, null, '107.8021000']
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', me.secret())
  walletLocal.setItem('veil_signer_public_key', me.publicKey())
  mockPasskey.mockResolvedValue(undefined)
  globalThis.fetch = jest.fn(async (asked: unknown, options?: { body?: string }) => {
    const url = String(asked)
    if (options?.body?.includes('getTransaction')) {
      const { id } = JSON.parse(options.body)
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: { status: node, latestLedgerCloseTime: String(Math.floor(Date.now() / 1000)) } }) }
    }
    if (url.includes('/operations')) {
      await receipt
      const records = got ? [{ type: 'path_payment_strict_send', to: me.publicKey(), asset_type: 'native', amount: got, transaction: { fee_charged: '100' } }] : []
      return { ok: true, status: 200, json: async () => ({ _embedded: { records } }) }
    }
    if (!url.includes('/accounts/')) return { ok: true, status: 200, json: async () => ({}) }
    await reading
    return { ok: status === 200, status, json: async () => account }
  }) as unknown as typeof fetch
  mockHorizon.loadAccount.mockImplementation(async () => Object.assign(new Account(me.publicKey(), '1'), account))
  mockHorizon.submitTransaction.mockImplementation(async (tx: { hash(): Buffer }) => ({ hash: tx.hash().toString('hex') }))
  // One USDC is 8.6414 XLM.
  mockHorizon.strictSendPaths.mockImplementation((paid: Asset, sent: string, [to]: Asset[]) => ({
    call: async () => ({
      records: [{
        destination_amount: (Number(sent) * (paid.isNative() ? 1 / 8.6414 : 8.6414)).toFixed(7),
        destination_asset_type: to.isNative() ? 'native' : 'credit_alphanum4',
        ...(!to.isNative() && { destination_asset_code: to.getCode(), destination_asset_issuer: to.getIssuer() }),
        path: [],
      }],
    }),
  }))
})
afterEach(() => { cleanup(); jest.restoreAllMocks() })

const button = (name: RegExp | string) => screen.getByRole('button', { name }) as HTMLButtonElement
const amount = () => screen.getByLabelText('You pay') as HTMLInputElement
const type = (typed: string) => fireEvent.change(amount(), { target: { value: typed } })
const wait = { timeout: 4_000 }
const step = (name: string) => screen.findByRole('heading', { name }, wait)
/** The block of the step the page is on, in words. */
const block = () => document.querySelector('[data-area="form"]')!.textContent
const beside = () => document.querySelector('[data-area="side"]')!.textContent
const picked = () => button(/^Paying with/).textContent
async function open(asked = '?from=USDC&to=XLM') {
  window.history.replaceState(null, '', `/swap${asked}`)
  await act(async () => { render(<SwapPage />) })
}
const priced = () => waitFor(() => expect(button('Review swap').disabled).toBe(false), wait)
/** Pays 12.5 USDC, up to the press that asks for the passkey. */
async function check(typed = '12.5') {
  type(typed)
  await priced()
  fireEvent.click(button('Review swap'))
  await waitFor(() => expect(button('Swap with your passkey').disabled).toBe(false))
}
const press = () => act(async () => { fireEvent.click(button('Swap with your passkey')) })
const refuse = (...operations: string[]) =>
  mockHorizon.submitTransaction.mockRejectedValueOnce({ response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations } } } } })
/** Lets an answer go that was held back. */
function held() {
  let go = () => {}
  const until = new Promise<void>((done) => { go = done })
  return { until, go: () => act(async () => { go(); await until }) }
}

describe('what is in the account after a swap', () => {
  it('is read again when the receipt is not waited for, and no sum of before stands there meanwhile', async () => {
    await open()
    await check()
    const late = held()
    receipt = late.until
    account = holding('149.3', '51.75')
    await press()
    await step('You got')
    fireEvent.click(button('Swap again'))
    expect(block()).toContain('Reading what you have')
    expect(block()).not.toContain('available')
    await late.go()
    expect(await screen.findByText((_, part) => part?.textContent === '51.75 USDC available')).toBeTruthy()
    expect(beside()).toContain('149.3')
  })

  it('is read again after one that was refused, and the reason stays', async () => {
    await open()
    await check()
    refuse('op_under_dest_min')
    account = holding('41.49', '64.25')
    await press()
    await step('The swap failed')
    await waitFor(() => expect(beside()).toContain('41.49'))
    expect(block()).toContain('The price dropped further than you allowed, so nothing went through.')
  })

  it.each([['that went through', 'You got'], ['that was refused', 'The swap failed']])('is not shown as it was before when it cannot be read after one %s', async (which, title) => {
    await open()
    await check()
    if (which === 'that was refused') refuse('op_under_dest_min')
    account = holding('149.3', '51.75')
    status = 503
    await press()
    await step(title)
    await waitFor(() => expect(beside()).toContain('Veil could not read what you have.'))
    expect(beside()).not.toMatch(/64\.25|41\.5/)
    status = 200
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-area="side"]')!).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(beside()).toContain('51.75'))
  })

  it('is not shown while the ledger does not say what the swap gave, and is read when one goes on', async () => {
    await open()
    await check()
    got = null
    await press()
    await step('It went through')
    expect(beside()).toContain('Veil could not read what you have.')
    expect(beside()).not.toMatch(/64\.25|41\.5/)
    account = holding('149.3', '51.75')
    fireEvent.click(button('Swap again'))
    expect(await screen.findByText((_, part) => part?.textContent === '51.75 USDC available')).toBeTruthy()
  })

  it('is asked for again together with what the swap gave', async () => {
    await open()
    await check()
    got = null
    await press()
    await step('It went through')
    const again = async () => {
      const list = document.querySelector<HTMLElement>('[data-area="side"]')!
      await act(async () => { fireEvent.click(within(list).getByRole('button', { name: 'Try again' })) })
    }
    await again()
    await waitFor(() => expect(beside()).toContain('Veil could not read what you have.'))
    expect(beside()).not.toMatch(/64\.25|41\.5/)
    got = '107.8021000'
    account = holding('149.3', '51.75')
    await again()
    await step('You got')
    await waitFor(() => expect(beside()).toContain('What you have now'))
    expect(beside()).toContain('51.75')
    expect(block()).toContain('107.8021 XLM')
  })

  it.each([['Swap again', 'You got'], ['Try again', 'The swap failed']])('is asked for once more by "%s" when it could not be read', async (name, title) => {
    await open()
    await check()
    if (name === 'Try again') refuse('op_under_dest_min')
    status = 503
    await press()
    await step(title)
    await waitFor(() => expect(beside()).toContain('Veil could not read what you have.'))
    status = 200
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-area="form"]')!).getByRole('button', { name }))
    await waitFor(() => expect(block()).toContain('64.25 USDC available'))
  })

  it('comes late: the coin that was picked since stays', async () => {
    await open()
    await check()
    const late = held()
    receipt = late.until
    await press()
    await step('You got')
    fireEvent.click(button('Swap again'))
    fireEvent.click(button(/^Paying with/))
    fireEvent.click(screen.getByRole('option', { name: /EURC/ }))
    type('7')
    await late.go()
    await screen.findByText((_, part) => part?.textContent === '18.4 EURC available')
    expect(picked()).toBe('EURC')
    expect(amount().value).toBe('7')
  })
})

describe('a swap that nobody confirmed', () => {
  const left = (what = '12.5 USDC for XLM') => keepTrade('mainnet', me.publicKey(), { hash: HASH, until: Math.floor(Date.now() / 1000) + 60, what }, 'swap')

  it('is where the page opens, with what it was', async () => {
    left()
    await open('')
    expect(screen.getByRole('heading', { name: 'Sent, not confirmed yet' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Swap USDC for XLM' })).toBeTruthy()
    const words = '12.5 USDC for XLM. Stellar has not said yet whether your swap went through. Do not swap again until it has. Veil keeps asking while this page is open, and shows the answer here. With a connection, that takes about two minutes at most.'
    expect(screen.getByRole('status').textContent).toBe(words)
    // A screen reader says all of it with the heading.
    expect(screen.getByRole('heading', { name: 'Sent, not confirmed yet', description: words })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Review|again|Done/ })).toBeNull()
    fireEvent.click(button('Go to Home'))
    expect(mockPush).toHaveBeenCalledWith('/dashboard')
  })

  it('went through: the receipt is whole, also when the page was closed since', async () => {
    left()
    node = 'SUCCESS'
    account = holding('149.3', '51.75')
    await open('')
    await step('You got')
    await waitFor(() => expect(block()).toContain('107.8021 XLM'))
    expect(block()).toContain('You paid12.5 USDC')
    expect(block()).toContain('Network fee0.00001 XLM')
    await waitFor(() => expect(beside()).toContain('149.3'))
    expect(sentTrade('mainnet', me.publicKey(), 'swap')).toBeNull()
  })

  it('went through, and the ledger does not say what it gave: names the swap', async () => {
    left()
    ;[node, got] = ['SUCCESS', null]
    await open('')
    await step('It went through')
    expect(block()).toContain('You swapped 12.5 USDC for XLM. Veil could not read just now how much you got.')
    expect(block()).not.toMatch(/undefined|NaN|about/)
  })

  it('went through: what was read of the account before that was known does not count', async () => {
    left()
    ;[node, got] = ['SUCCESS', null]
    const early = held()
    reading = early.until
    await open('')
    await step('It went through')
    await early.go()
    expect(beside()).toContain('Veil could not read what you have.')
    expect(beside()).not.toMatch(/64\.25|41\.5/)
  })

  it('is asked about also when another window sent one at the same moment, which stays kept', async () => {
    await open()
    await check()
    node = 'SUCCESS'
    mockHorizon.submitTransaction.mockImplementationOnce(async () => {
      left('5 USDC for XLM')
      throw new Error('Network Error')
    })
    await press()
    await step('You got')
    expect(sentTrade('mainnet', me.publicKey(), 'swap')?.what).toBe('5 USDC for XLM')
  })

  it('did not go through: says that nothing was swapped, and the form opens', async () => {
    left()
    node = 'FAILED'
    await open('')
    await step('The swap failed')
    expect(block()).toContain('It did not go through, and nothing was swapped.')
    fireEvent.click(button('Try again'))
    expect(amount().value).toBe('')
  })

  it.each([
    ['is not known yet', 'NOT_FOUND', 'Your last swap is not confirmed yet, so nothing more was swapped. Wait two minutes, then try again.', '12.5'],
    ['went through', 'SUCCESS', 'Your last swap went through: 5 USDC for XLM. Nothing more was swapped now. Look at what you have, then swap again if you still want to.', ''],
  ])('in another window, of which %s: no other is made, and it is not said that one failed', async (_, says, why, typed) => {
    await open()
    await check()
    left('5 USDC for XLM')
    node = says
    account = holding('84.7', '59.25')
    await press()
    await step('Nothing was swapped now')
    expect(block()).toContain(why)
    await waitFor(() => expect(beside()).toContain('59.25'))
    expect(block()).toContain(why)
    fireEvent.click(button('Back to the form'))
    expect(amount().value).toBe(typed)
    expect(mockPasskey).not.toHaveBeenCalled()
    expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()
  })
})

it('two presses in the same moment make one swap', async () => {
  await open()
  await check()
  const go = button('Swap with your passkey')
  await act(async () => { go.click(); go.click() })
  await step('You got')
  expect(mockPasskey).toHaveBeenCalledTimes(1)
  expect(mockHorizon.submitTransaction).toHaveBeenCalledTimes(1)
})

describe('a swap that was not made', () => {
  const failed = async () => { await open(); await check(); await press(); await step('The swap failed') }

  it('because the passkey was closed: the check says so quietly until the next try', async () => {
    await open()
    await check()
    mockPasskey.mockRejectedValueOnce(new PasskeyCeremonyError('cancelled', 'Passkey cancelled. Nothing was sent.'))
    await press()
    await step('Check it. You get about')
    expect(screen.getByRole('status').textContent).toBe('Your passkey was not used, so nothing was sent.')
    // Breaks: it stands under both buttons, out of sight on a phone, and a screen reader does not say it with the step.
    expect(screen.getByRole('heading', { name: 'Check it. You get about', description: '108.0175 XLM Your passkey was not used, so nothing was sent.' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(button('Change it'))
    fireEvent.click(button('Review swap'))
    expect(screen.queryByText(/passkey was not used/)).toBeNull()
  })

  it('because the key is not in this browser any more: says where to open the account', async () => {
    await open()
    await check()
    walletSession.removeItem('veil_signer_secret')
    await press()
    await step('The swap failed')
    expect(block()).toContain('Your spending account is not open in this browser, so nothing was sent. Open it at Home, then swap again.')
    fireEvent.click(button('Go to Home'))
    expect(mockPush).toHaveBeenCalledWith('/dashboard')
  })

  it.each([['known', me.publicKey()], ['not known', null]])('because the key is not in this browser, its address is %s: the form says so before a price is reviewed', async (_, address) => {
    walletSession.removeItem('veil_signer_secret')
    if (!address) walletLocal.removeItem('veil_signer_public_key')
    await open()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Your spending account is not open in this browser. Go to Home and tap “Set up fee-payer” first.')
    expect(within(alert).getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/dashboard')
    expect(document.body.textContent).not.toContain('has nothing in it yet')
    type('12.5')
    if (address) await waitFor(() => expect(screen.getByLabelText('Amount you receive').textContent).toMatch(/^108/), wait)
    expect(button('Review swap').disabled).toBe(true)
  })

  it('because nobody answers about the account: it is under way once the passkey is approved, and is not waited for without an end', async () => {
    await open()
    await check()
    const approved = held()
    mockPasskey.mockReturnValueOnce(approved.until)
    mockHorizon.loadAccount.mockReturnValueOnce(new Promise(() => {}))
    jest.useFakeTimers()
    try {
      await press()
      expect(screen.getByRole('heading', { name: 'Waiting for your passkey' })).toBeTruthy()
      expect(block()).toContain('Approve it')
      await approved.go()
      expect(screen.getByRole('heading', { name: 'Swapping' })).toBeTruthy()
      expect(block()).toContain('12.5 USDC for about 108.0175 XLM. Veil is making the swap.')
      expect(block()).not.toMatch(/Approve|confirm/)
      await act(async () => { await jest.advanceTimersByTimeAsync(11_000) })
      expect(screen.getByRole('heading', { name: 'The swap failed' })).toBeTruthy()
      expect(block()).toContain('Nothing was sent. Veil could not read your account just now. Check your connection.')
      expect(mockHorizon.submitTransaction).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })

  it('because the account could not be read just before: says that nothing was sent', async () => {
    // What the SDK has when Horizon is asked too often, over HTTP/2: no words at all.
    mockHorizon.loadAccount.mockRejectedValueOnce(Object.assign(new Error(''), { response: { status: 429 } }))
    await failed()
    expect(block()).toContain('Nothing was sent. Veil could not read your account just now. Check your connection.')
  })

  it('because Stellar refused it: in words of a swap, with one Try again', async () => {
    refuse('op_success', 'op_line_full')
    await failed()
    expect(block()).toContain('Nothing was swapped: your account cannot hold more XLM.')
    expect(block()!.match(/Try again/g)).toHaveLength(1)
  })
})

it('a receipt that cannot be read says so, and what the swap gave at least', async () => {
  got = null
  await open()
  await check()
  await press()
  await step('It went through')
  const words = 'Veil could not read just now how much you got. It is about 108.0175 XLM, and never less than 107.4774125 XLM.'
  expect(screen.getByRole('status').textContent).toBe(words)
  expect(block()).not.toContain('You were to get')
})
