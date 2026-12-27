/** Swap on mainnet: a price counts for what it was asked for and for nothing else, and is asked for again when it is no longer new. Nothing here reaches a network. */
process.env.NEXT_PUBLIC_WRAITH_URL = 'https://fees.invalid'
localStorage.setItem('veil_network', 'mainnet')
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Asset, Keypair } from '@stellar/stellar-sdk'
import { flushSync } from 'react-dom'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
const mockHorizon = { strictSendPaths: jest.fn(), orderbook: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => mockHorizon) } }
})

import SwapPage from '../../app/swap/page'
import { getUsdcIssuer } from '../../lib/network'
import { walletSession } from '../../lib/walletStorage'

const me = Keypair.random()
const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: getUsdcIssuer(), balance: '64.25' }
const xlm = { asset_type: 'native', balance: '41.5', selling_liabilities: '0', buying_liabilities: '0' }
/** What the exchange gives for one of what is paid. */
let gives: number

beforeEach(() => {
  jest.clearAllMocks()
  for (const key of Object.keys(localStorage)) if (key !== 'veil_network') localStorage.removeItem(key)
  sessionStorage.clear()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
  gives = 0.2
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', me.secret())
  globalThis.fetch = jest.fn(async (asked: unknown) => {
    const body = String(asked).includes('/accounts/') ? { balances: [usdc, xlm], subentry_count: 1, num_sponsoring: 0, num_sponsored: 0 } : {}
    return { ok: true, status: 200, json: async () => body }
  }) as unknown as typeof fetch
  mockHorizon.strictSendPaths.mockImplementation((_paid: Asset, sent: string, [to]: Asset[]) => ({ call: async () => ({ records: [pays(to, (Number(sent) * gives).toFixed(7))] }) }))
})
afterEach(() => { cleanup(); jest.restoreAllMocks() })

/** A way through the exchange that ends in this much of `to`. */
const pays = (to: Asset, destination_amount: string) => ({
  destination_amount,
  destination_asset_type: to.isNative() ? 'native' : 'credit_alphanum4',
  ...(!to.isNative() && { destination_asset_code: to.getCode(), destination_asset_issuer: to.getIssuer() }),
  path: [],
})
const button = (name: RegExp | string) => screen.getByRole('button', { name }) as HTMLButtonElement
const amount = () => screen.getByLabelText('You pay') as HTMLInputElement
const gets = () => screen.getByLabelText('Amount you receive')
const type = (typed: string) => fireEvent.change(amount(), { target: { value: typed } })
const review = () => button('Review swap')
const check = () => screen.queryByRole('heading', { name: /^Check it/ })
const asked = () => mockHorizon.strictSendPaths.mock.calls.map(([, sent]) => sent)
const wait = { timeout: 4_000 }
const priced = () => waitFor(() => expect(review().disabled).toBe(false), wait)
async function open() {
  window.history.replaceState(null, '', '/swap')
  render(<SwapPage />)
  await screen.findByText(/available$/)
}
/** Two presses in a row, the second before the page has come round to all that the first one changes. */
function atOnce(first: () => void, second: () => void) {
  const jsdom = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  jsdom.IS_REACT_ACT_ENVIRONMENT = false
  try {
    flushSync(first)
    second()
  } finally {
    jsdom.IS_REACT_ACT_ENVIRONMENT = true
  }
}

describe('a price', () => {
  it.each([
    ['another amount', () => button('The most you can swap').click()],
    ['another room', () => button('1%').click()],
    ['another coin', () => screen.getByRole('option', { name: /USDY/ }).click()],
  ])('is not reviewed for %s, however fast the two presses come', async (_, change) => {
    await open()
    type('10')
    await priced()
    fireEvent.click(button('Change how far the price may drop'))
    fireEvent.click(button(/^Receiving/))
    atOnce(change, () => review().click())
    await act(async () => {})
    expect(check()).toBeNull()
    // The new one is asked for, and then that is reviewed.
    await priced()
    fireEvent.click(review())
    expect(check()).toBeTruthy()
  })

  it('is asked for again when Review is pressed half a minute later, and the check opens with the new one', async () => {
    await open()
    type('10')
    await priced()
    gives = 0.19
    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + 31_000)
    fireEvent.click(review())
    expect(check()).toBeNull()
    await waitFor(() => expect(check()).toBeTruthy(), wait)
    expect(asked()).toEqual(['10', '10'])
    expect(document.body.textContent).toContain('Never less than1.8905 USDC')
  })

  it('that is asked for again opens no check when something was changed meanwhile', async () => {
    await open()
    type('10')
    await priced()
    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + 31_000)
    fireEvent.click(review())
    type('20')
    await waitFor(() => expect(gets().textContent).toMatch(/^4/), wait)
    await priced()
    expect(check()).toBeNull()
  })

  it('stays when one looks at the check and goes back', async () => {
    await open()
    type('10')
    await priced()
    fireEvent.click(review())
    fireEvent.click(button('Change it'))
    expect(review().disabled).toBe(false)
    expect(asked()).toEqual(['10'])
  })
})

it('the letters keep their size while another price is asked for', async () => {
  gives = 115.7123
  await open()
  const long = () => document.querySelector('form')!.getAttribute('data-long')
  type('12.345')
  expect(long()).toBeNull()
  await priced()
  expect(gets().textContent).toContain('1,428.4683')
  expect(long()).toBe('true')
  type('12.3456')
  expect(long()).toBe('true')
})

describe('a price that does not come', () => {
  it('is said without a figure, and can be asked for again', async () => {
    mockHorizon.strictSendPaths.mockReturnValueOnce({ call: async () => { throw new Error('Service Unavailable') } })
    await open()
    expect(gets().textContent).toMatch(/^0/)
    type('10')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Veil could not get a price just now. Check your connection. Try again'), wait)
    expect(gets().textContent).toBe('')
    expect(document.body.textContent).toContain('PriceNo price just now')
    fireEvent.click(button('Try again'))
    // The button goes away, so the keyboard is taken to the amount.
    expect(document.activeElement).toBe(amount())
    await priced()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(gets().textContent).toMatch(/^2/)
  })

  it('because nobody answers is not waited for without an end', async () => {
    mockHorizon.strictSendPaths.mockReturnValue({ call: () => new Promise(() => {}) })
    await open()
    jest.useFakeTimers()
    try {
      type('10')
      await act(async () => { await jest.advanceTimersByTimeAsync(12_000) })
      expect(screen.getByRole('alert').textContent).toContain('Veil could not get a price just now.')
    } finally {
      jest.useRealTimers()
    }
  })

  it('because nobody offers the coin: names what was asked for', async () => {
    mockHorizon.strictSendPaths.mockReturnValue({ call: async () => ({ records: [] }) })
    await open()
    type('6')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Nobody offers USDC for 6 XLM just now. Try another amount or another coin.'), wait)
    expect(document.body.textContent).toContain('PriceNo price just now')
  })

  it.each([['0.0000009', '0.0000001'], ['0.0000001', '0.0000000']])('because the amount is too little (%s): says so', async (typed, comes) => {
    mockHorizon.strictSendPaths.mockImplementation((_paid: Asset, _sent: string, [to]: Asset[]) => ({ call: async () => ({ records: [pays(to, comes)] }) }))
    await open()
    type(typed)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That is too little to swap.'), wait)
    expect(review().disabled).toBe(true)
  })
})

describe('beside the market price', () => {
  /** What an XLM is worth: whoever buys one gives a fifth of a dollar, and so asks whoever sells one. */
  const offers = [{ price_r: { n: 1, d: 5 }, amount: '900' }]
  const books = (call: () => Promise<unknown>) => mockHorizon.orderbook.mockReturnValue({ limit: () => ({ call }) })
  beforeEach(() => { books(async () => ({ bids: offers, asks: offers })) })
  afterEach(() => { mockHorizon.orderbook.mockReset() })
  const market = () => document.body.textContent!.match(/[^.%]*(\d+\.\d+%)?[^.%]*market price/i)?.[0]

  it.each([[0.2, 'At the market price'], [0.209, 'At the market price'], [0.19976, '0.12% under the market price'], [0.1961, '1.95% under the market price']])(
    'a price that loses little is not spoken of on the form, and the check has it in small words: %s',
    async (rate, words) => {
      gives = rate
      await open()
      type('30')
      await priced()
      expect(market()).toBeUndefined()
      fireEvent.click(review())
      expect(screen.getByText(words).closest('dd')!.textContent).toMatch(/^1 XLM is /)
    },
  )

  it('a price that loses 2% or more is told with the form, and can be reviewed', async () => {
    gives = 0.194
    await open()
    type('30')
    await priced()
    expect(document.getElementById('swap-error')!.textContent).toBe('You get 3.00% less than at the market price. A smaller sum may get a better price.')
    expect(amount().getAttribute('aria-describedby')).toBe('swap-error')
    expect(amount().getAttribute('aria-invalid')).toBeNull()
    fireEvent.click(review())
    expect(screen.getByText('3.00% under the market price')).toBeTruthy()
  })

  it('at a price that loses more than 5% nothing is swapped', async () => {
    gives = 0.15
    await open()
    type('30')
    await waitFor(() => expect(gets().textContent).toMatch(/^4\.5/), wait)
    expect(document.getElementById('swap-error')!.textContent).toBe('This price is 25.00% worse than the market price, so Veil does not swap at it. A smaller sum may get a better price.')
    expect(amount().getAttribute('aria-invalid')).toBe('true')
    expect(review().disabled).toBe(true)
    fireEvent.submit(amount().form!)
    expect(check()).toBeNull()
  })

  it('a new price that loses too much opens no check, although Review was pressed', async () => {
    await open()
    type('30')
    await priced()
    gives = 0.15
    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + 31_000)
    fireEvent.click(review())
    await waitFor(() => expect(document.getElementById('swap-error')?.textContent).toMatch(/^This price is 25\.00% worse/), wait)
    expect(check()).toBeNull()
  })

  it('both are asked for at the same moment', async () => {
    let answer = (_: unknown) => {}
    mockHorizon.strictSendPaths.mockReturnValue({ call: () => new Promise((resolve) => { answer = resolve }) })
    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + 62_000)
    await open()
    type('30')
    await waitFor(() => expect(asked()).toEqual(['30']), wait)
    expect(mockHorizon.orderbook).toHaveBeenCalledTimes(1)
    await act(async () => answer({ records: [pays(new Asset('USDC', getUsdcIssuer()), '6')] }))
    expect(review().disabled).toBe(false)
  })

  it('that does not come within two seconds, the price is shown without it, and the check says so', async () => {
    books(() => new Promise(() => {}))
    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + 93_000)
    await open()
    type('30')
    await priced()
    expect(market()).toBeUndefined()
    fireEvent.click(review())
    expect(document.body.textContent).toContain('Veil could not work out the market price just now, so it cannot tell whether this one is good.')
  })
})

describe('the amount', () => {
  it('that comes back is what is paid after the turn, without zeros at its end', async () => {
    gives = 0.11571
    await open()
    type('10')
    await priced()
    fireEvent.click(button('Pay with USDC and get XLM instead'))
    expect(amount().value).toBe('1.1571')
  })

  it('is as it was typed when the coins change places and back before there is a price', async () => {
    gives = 0.11571
    await open()
    type('10,5')
    await priced()
    fireEvent.click(button('Pay with USDC and get XLM instead'))
    expect(amount().value).toBe('1.214955')
    fireEvent.click(button('Pay with XLM and get USDC instead'))
    expect(amount().value).toBe('10,5')
    // What was typed since is another swap.
    fireEvent.click(button('Pay with USDC and get XLM instead'))
    type('3')
    fireEvent.click(button('Pay with XLM and get USDC instead'))
    expect(amount().value).toBe('')
  })

  it('moves nothing under it when the price comes: how far it may drop has its own line from the start', async () => {
    await open()
    const row = () => [...screen.getByText('Never less than').parentElement!.children].map((part) => part.textContent)
    const room = '0.5% below the price now Change'
    expect(row()).toEqual(['Never less than', room])
    type('10')
    await priced()
    expect(row()).toEqual(['Never less than', expect.stringMatching(/^[\d.]+ USDC$/), room])
  })

  it('takes a comma for the decimals, also after a nought', async () => {
    await open()
    for (const key of '0,125') type(amount().value + key)
    await priced()
    expect(amount().value).toBe('0,125')
    expect(asked()).toEqual(['0.125'])
  })

  it('stays as it was typed, and "1,000" is asked about key by key too', async () => {
    await open()
    for (const key of '1,000') type(amount().value + key)
    expect(amount().value).toBe('1,000')
    expect(screen.getByRole('alert').textContent).toBe('Write the amount in numbers, like 12.5 or 12,5, with at most 7 decimals.')
    type('12,5')
    expect(amount().value).toBe('12,5')
    await priced()
    expect(asked()).toEqual(['12.5'])
  })
})
