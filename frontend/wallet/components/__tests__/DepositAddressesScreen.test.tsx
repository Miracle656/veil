/**
 * Deposit addresses (app/receive/addresses) as a person uses it: making the
 * first, what is given to the payer, watching it get paid, and the list. The
 * RPC is a stand-in, and all between it and the screen is the real thing.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { StrKey } from '@stellar/stellar-sdk'
import { decodeMuxedContract } from '@veil/muxed-contract'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  return { ...real, chosen, getNetwork: () => real.NETWORKS[chosen.name], getNetworkName: () => chosen.name }
})
const mockOpen = { onMainnet: true }
jest.mock('../../lib/depositsOpen', () => ({ CONTRACT_ADDRESSES_ON_MAINNET: false, get DEPOSITS_ON_MAINNET() { return mockOpen.onMainnet } }))
const mockSetup = { is: 'this-website' }
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getWalletSetup: async () => mockSetup.is }))
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('qrcode.react', () => ({
  QRCodeCanvas: ({ value, 'aria-label': label }: { value: string; 'aria-label': string }) =>
    jest.requireActual('react').createElement('i', { 'data-qr': value, 'aria-label': label }),
}))

import DepositAddressesPage from '../../app/receive/addresses/page'
import { depositAddresses, depositListFile, makeDepositAddress, readPayLink, takeOffDepositAddress, type NewAddress } from '../../lib/depositAddresses'
import { forgetDeposits } from '../../lib/depositsKept'
import { walletLocal, walletSession } from '../../lib/walletStorage'
import { paymentEvent, rpcAnswer, type Payment, type PaymentEvent } from '../../lib/__tests__/fixtures/depositEvents'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen
const router = (jest.requireMock('next/navigation') as { useRouter: () => { replace: jest.Mock } }).useRouter()

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 1))
const PAYER = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3))
const copied = jest.fn(async (_text: string) => {})

const chain = { events: [] as PaymentEvent[], latest: 100, down: false, looks: 0 }
const pay = (id: string, amount: string, asset: Payment['asset'] = 'USDC') => {
  chain.latest += 1
  chain.events = [...chain.events, paymentEvent({ to: WALLET, from: PAYER, id, asset, amount: BigInt(Math.round(Number(amount) * 1e7)), ledger: chain.latest })]
}

let hidden = false
beforeEach(() => {
  jest.useFakeTimers()
  Object.assign(chain, { events: [], latest: 100, down: false, looks: 0 })
  hidden = false
  Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true })
  chosenNetwork.name = 'testnet'
  mockOpen.onMainnet = true
  forgetDeposits()
  localStorage.clear()
  sessionStorage.clear()
  router.replace.mockClear()
  copied.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: copied }, configurable: true })
  walletSession.setItem('invisible_wallet_address', WALLET)
  global.fetch = jest.fn(async (_url: string, init: { body: string }) => {
    if (init.body.includes('getEvents')) chain.looks += 1
    if (chain.down) throw new TypeError('Failed to fetch')
    return rpcAnswer(init.body, chain.events, chain.latest)
  }) as unknown as typeof fetch
})
afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

/** Lets `ms` go by, and what was asked in it be answered. */
const later = (ms = 0) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)))
const open = async () => {
  const view = render(<DepositAddressesPage />)
  await later()
  return view
}
const has = (wanted: Partial<NewAddress> = {}) => {
  const result = makeDepositAddress(WALLET, { name: 'Kemi', fromLedger: 90, ...wanted })
  if (!result.ok) throw new Error(result.reason)
  return result.made
}
const row = (name: RegExp) => screen.getByRole('button', { name })
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }))
  await later()
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const text = () => (document.body.textContent ?? '').replace(/ /g, ' ')

const LEAD = 'Your own address, with a name tag on it. Give one to each customer or invoice, and see who paid.'
const example = () => screen.queryByRole('region', { name: 'Example' })
/** The before and after, as a screen reader meets it: two headings, each with its list, then what they have in common. */
function expectTheExample() {
  const shown = example()!
  const said = Array.from(shown.querySelectorAll('h2, li, p'), (each) => each.textContent)
  expect(said).toEqual([
    'Example',
    'You gave everybody your address',
    '+5 XLM from GBTH…7QKD',
    '+5 XLM from GDEB…X3RJ',
    'Who still owes you? No idea.',
    'You gave each one a deposit address',
    'Kemi +5 XLM Paid',
    'Bola +5 XLM Paid',
    'Chidi Waiting',
    'The money goes to the same wallet both times. A deposit address is just your address with a name tag on it.',
  ])
  expect(within(shown).getAllByRole('heading')).toHaveLength(2)
  expect(within(shown).getAllByRole('list')).toHaveLength(2)
  // Nobody's data: there is nothing to press, open or copy.
  expect(shown.querySelector('a, button, input, [tabindex], [role="button"]')).toBeNull()
  return shown
}

describe('with no address yet', () => {
  it('says what this is, and has the form for the first one open', async () => {
    await open()
    expect(text()).toContain(LEAD)
    expect(screen.getByPlaceholderText('Kemi, or Invoice 104')).toBe(screen.getByLabelText('Who or what is it for?'))
    expect(screen.getByRole('form', { name: 'Make your first address' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(chain.looks).toBe(0)
  })

  it('makes one from the wallet’s own address, opens it, and gives a link without the private name', async () => {
    await open()
    type('Who or what is it for?', 'Kemi, who still owes me')
    await press('USDC')
    type('How much USDC?', '12.5')
    type('A few words to the payer', 'Three cakes')
    await press('Make address')

    const [made] = depositAddresses(WALLET)
    expect(made).toMatchObject({ name: 'Kemi, who still owes me', asset: 'USDC', amount: 125000000n, note: 'Three cakes', fromLedger: 100 })
    expect(decodeMuxedContract(made.address)).toEqual({ contract: WALLET, id: BigInt(made.id) })
    expect(row(/^Kemi, who still owes me/).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(row(/^Kemi, who still owes me/))

    const one = screen.getByRole('region', { name: 'Kemi, who still owes me' })
    expect(one.querySelector('.veil-address')?.textContent).toBe(made.address)
    expect(one.querySelector('[data-qr]')?.getAttribute('data-qr')).toBe(made.address)
    expect(one.textContent).toContain('For the test network only')
    // An error report notes labels (lib/sentry.ts), and only the owner sees this name.
    for (const each of document.querySelectorAll('[aria-label], [title]')) {
      expect(`${each.getAttribute('aria-label')} ${each.getAttribute('title')}`).not.toContain('owes')
    }

    await press('Copy address')
    expect(copied).toHaveBeenLastCalledWith(made.address)
    await press('Copy pay link')
    const link = new URL(copied.mock.calls.at(-1)![0])
    expect(link.pathname).toBe(`/pay/${made.address}`)
    expect(link.href).not.toContain('owes')
    expect(readPayLink(made.address, link.searchParams)).toMatchObject({ ok: true, network: 'testnet', id: made.id, asset: 'USDC', amount: 125000000n, note: 'Three cakes', fromLedger: 100 })
    expect(screen.getByRole('link', { name: 'Pay page' }).getAttribute('href')).toBe(link.href)
  })

  it('shows before the form what they are for, until there is one', async () => {
    await open()
    const form = screen.getByRole('form', { name: 'Make your first address' })
    expect(expectTheExample().compareDocumentPosition(form)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    type('Who or what is it for?', 'Kemi')
    await press('Make address')
    expect(row(/^Kemi/)).toBeTruthy()
    expect(example()).toBeNull()
    await press('New address')
    expect(screen.getByRole('form', { name: 'New address' })).toBeTruthy()
    expect(example()).toBeNull()
  })

  it('makes one while the network is down', async () => {
    chain.down = true
    await open()
    type('Who or what is it for?', 'Kemi')
    await press('Make address')
    expect(depositAddresses(WALLET)).toMatchObject([{ name: 'Kemi', fromLedger: null }])
  })

  it('says what is wrong with what was typed, and keeps it', async () => {
    await open()
    await press('Make address')
    expect(screen.getByRole('alert').textContent).toBe('Give it a name, so that you know who paid.')
    expect(document.activeElement).toBe(screen.getByLabelText('Who or what is it for?'))
    type('Who or what is it for?', 'Kemi')
    await press('XLM')
    type('How much XLM?', '1,000')
    await press('Make address')
    expect(screen.getByRole('alert').textContent).toContain('Write the amount in numbers')
    const amount = screen.getByLabelText('How much XLM?') as HTMLInputElement
    expect(amount.value).toBe('1,000')
    expect(document.activeElement).toBe(amount)
    expect(amount.getAttribute('aria-invalid')).toBe('true')
    expect(amount.getAttribute('aria-describedby')!.split(' ')).toContain(screen.getByRole('alert').id)
    expect(screen.getByLabelText('Who or what is it for?').getAttribute('aria-invalid')).toBeNull()
    expect(depositAddresses(WALLET)).toEqual([])
    // Asking for no asset, there is no amount either, whatever was typed before.
    await press('Any')
    await press('Make address')
    expect(depositAddresses(WALLET)).toMatchObject([{ asset: null, amount: null }])
  })
})

describe('the list', () => {
  it('has no example beside it', async () => {
    has()
    await open()
    expect(row(/^Kemi/)).toBeTruthy()
    expect(text()).toContain(LEAD)
    expect(example()).toBeNull()
  })

  it('shows each with how it stands, and one QR at a time', async () => {
    const waiting = has({ name: 'Waiting one', asset: 'XLM', amount: '3' })
    const part = has({ name: 'Part one', asset: 'USDC', amount: '25' })
    const paid = has({ name: 'Paid one', asset: 'USDC', amount: '5' })
    const over = has({ name: 'Over one', asset: 'USDC', amount: '5' })
    const any = has({ name: 'Tips' })
    pay(part.id, '10')
    pay(paid.id, '2')
    pay(paid.id, '3')
    pay(over.id, '7.5')
    pay(any.id, '1', 'XLM')
    pay(any.id, '2')
    await open()
    const said = (name: RegExp) => row(name).textContent?.replace(/ /g, ' ')
    expect(said(/^Waiting one/)).toBe('Waiting oneAsks for 3 XLMWaiting')
    expect(said(/^Part one/)).toBe('Part oneAsks for 25 USDC10 USDCPart paid')
    expect(said(/^Paid one/)).toBe('Paid oneAsked for 5 USDC5 USDCPaid')
    expect(said(/^Over one/)).toBe('Over oneAsked for 5 USDC7.5 USDCPaid more than asked')
    expect(said(/^Tips/)).toBe('TipsAny amount, in any asset1 XLM + 2 USDCCame in')

    expect(document.querySelectorAll('[data-qr]')).toHaveLength(0)
    await press(/^Part one/)
    expect(text()).toContain('10 USDC came in, 15 USDC still to come')
    await press(/^Waiting one/)
    expect(Array.from(document.querySelectorAll('[data-qr]'), (qr) => qr.getAttribute('data-qr'))).toEqual([waiting.address])
    await press(/^Waiting one/)
    expect(document.querySelectorAll('[data-qr]')).toHaveLength(0)
  })

  it('shows who paid with a link to the transaction, and keeps apart what was not asked for', async () => {
    const made = has({ asset: 'USDC', amount: '5' })
    pay(made.id, '5')
    pay(made.id, '1', 'XLM')
    await open()
    await press(/^Kemi/)
    const came = screen.getByRole('region', { name: 'Paid' })
    expect(within(came).getAllByRole('listitem')).toHaveLength(1)
    expect(within(came).getByRole('link', { name: 'Transaction' }).getAttribute('href')).toBe(
      `https://stellar.expert/explorer/testnet/tx/${chain.events[0].txHash}`,
    )
    expect(within(came).getAllByRole('link')[0].getAttribute('href')).toBe(`https://stellar.expert/explorer/testnet/account/${PAYER}`)
    expect(screen.getByRole('region', { name: 'Came in, but not in USDC' }).textContent).toContain('1 XLM')
    expect(row(/^Kemi/).textContent).toContain('Paid')
  })

  describe('once all of it came in', () => {
    const receipt = () => screen.getByRole('region', { name: 'Paid' })
    const one = () => screen.getByRole('region', { name: 'Kemi' })
    const said = (part: HTMLElement) => part.textContent!.replace(/\u00A0/g, ' ')
    /** Everything that a second payment could be made with. */
    const expectNoWayToPay = (made: { address: string }) => {
      expect(document.querySelector('[data-qr], canvas')).toBeNull()
      expect(document.body.innerHTML).not.toContain(made.address)
      expect(said(document.body)).not.toContain(made.address)
      expect(document.querySelector('a[href*="/pay/"]')).toBeNull()
      expect(screen.queryByRole('button', { name: /copy|share|save qr/i })).toBeNull()
      expect(screen.queryByRole('link', { name: /pay page/i })).toBeNull()
    }

    // Breaks: somebody opens an invoice that was paid, sees its link and its QR, and it is paid twice.
    it('is a receipt, with nothing left to pay it with', async () => {
      const made = has({ asset: 'USDC', amount: '5', note: 'Three cakes' })
      await open()
      await press(/^Kemi/)
      expect(document.querySelector('[data-qr]')).toBeTruthy()
      expect(one().querySelector('.on-teal')).toBeNull()
      pay(made.id, '5')
      await later(6_000)

      expectNoWayToPay(made)
      expect(one().querySelector('.on-teal')).toBeTruthy()
      expect(receipt().querySelector('.veil-form__said')!.textContent).toBe('5 USDC')
      expect(said(receipt())).toContain(`From ${PAYER.slice(0, 4)}`)
      expect(within(receipt()).getByText('Three cakes').tagName).toBe('Q')
      // A receipt is read on another day, so it has the day and the year.
      expect(said(receipt())).toContain(new Date(chain.events[0].ledgerClosedAt).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }))
      expect(within(receipt()).getByRole('link', { name: 'Transaction' }).getAttribute('href')).toContain(chain.events[0].txHash)
      expect(said(receipt())).not.toContain('more than')
      expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Take off the list' })).toBeTruthy()
    })

    it('shows the address again to whoever asks for it, and says that it was paid', async () => {
      const made = has({ asset: 'USDC', amount: '5' })
      pay(made.id, '5')
      await open()
      await press(/^Kemi/)
      expectNoWayToPay(made)
      expect(row(/^Show the address again/).getAttribute('aria-expanded')).toBe('false')
      await press('Show the address again')
      expect(said(one())).toContain('This one was paid already. If somebody pays it again, you are paid twice.')
      expect(document.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(made.address)
      await press('Copy pay link')
      expect(copied.mock.calls.at(-1)![0]).toContain(`/pay/${made.address}`)
      await press('Hide the address')
      expectNoWayToPay(made)
      // Shown once is not shown the next time.
      await press('Show the address again')
      await press(/^Kemi/)
      await press(/^Kemi/)
      expectNoWayToPay(made)
    })

    it('says by how much it is more than was asked for, and lists each payment', async () => {
      const made = has({ asset: 'USDC', amount: '5' })
      pay(made.id, '3')
      pay(made.id, '4.5')
      await open()
      await press(/^Kemi/)
      expectNoWayToPay(made)
      expect(receipt().querySelector('.veil-form__said')!.textContent).toBe('7.5 USDC')
      // The figure goes by its length, so that a long one is not cut in two between its digits.
      expect(receipt().style.getPropertyValue('--chars')).toBe('3')
      expect(said(receipt())).toContain('That is 2.5 USDC more than you asked for.')
      expect(within(receipt()).getAllByRole('listitem')).toHaveLength(2)
      expect(said(receipt())).toContain('4.5 USDC')
    })

    it('stays a receipt while Stellar does not answer', async () => {
      const made = has({ asset: 'USDC', amount: '5' })
      pay(made.id, '5')
      const { unmount } = await open()
      unmount()
      chain.down = true
      mockSetup.is = 'unknown'
      try {
        await open()
        await press(/^Kemi/)
        await later(5_000)
        expect(screen.getByRole('alert').textContent).toContain('The network did not answer just now.')
        expectNoWayToPay(made)
        expect(said(receipt())).toContain('Veil does not know yet whether this website can move it')
      } finally {
        mockSetup.is = 'this-website'
      }
    })

    it('says in the closed list that it asked, and not that it asks', async () => {
      pay(has({ asset: 'USDC', amount: '5' }).id, '5')
      await open()
      expect(said(row(/^Kemi/))).toBe('KemiAsked for 5 USDC5 USDCPaid')
    })

    // Breaks: the button under the keyboard goes as the money comes, and the keyboard is back at the top of the page.
    it('takes the keyboard to the receipt when the button it was on is gone, and nobody else', async () => {
      const made = has({ asset: 'USDC', amount: '5' })
      await open()
      await press(/^Kemi/)
      const link = row(/^Copy pay link/)
      link.focus()
      pay(made.id, '5')
      await later(6_000)
      expect(document.activeElement).toBe(within(receipt()).getByRole('heading', { name: 'Paid' }))
    })
  })

  // Breaks: a payer who still owes something is not sent the link again.
  it('keeps the link and the QR while something is missing, and where no amount was asked for', async () => {
    const part = has({ name: 'Part one', asset: 'USDC', amount: '25' })
    const tips = has({ name: 'Tips' })
    pay(part.id, '10')
    pay(tips.id, '2')
    await open()
    for (const [name, made, stands] of [[/^Part one/, part, '10 USDC came in, 15 USDC still to come'], [/^Tips/, tips, '2 USDC came in so far']] as const) {
      await press(name)
      expect(text()).toContain(stands)
      expect(document.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(made.address)
      expect(row(/^Copy pay link/).className).toBe('btn-gold')
      expect(screen.queryByRole('button', { name: 'Show the address again' })).toBeNull()
      expect(document.querySelector('.on-teal')).toBeNull()
    }
  })

  // Breaks: "Paid", and nobody says that the money still has to be moved, or where.
  it('says where the money is moved to be used, only when this website can move it', async () => {
    pay(has({ asset: 'USDC', amount: '5' }).id, '5')
    const { unmount } = await open()
    await press(/^Kemi/)
    const came = () => screen.getByRole('region', { name: 'Paid' })
    expect(came().textContent).toContain('It came in to your wallet’s own address. To use it, move it to your spending account on Home.')
    expect(within(came()).getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/dashboard')
    unmount()
    mockSetup.is = 'android-app'
    try {
      await open()
      await press(/^Kemi/)
      expect(came().textContent).not.toContain('To use it')
      expect(text()).toContain('What comes in here can only be moved with the Veil app on your phone.')
    } finally {
      mockSetup.is = 'this-website'
    }
  })

  it('gives an address another name', async () => {
    const made = has()
    await open()
    await press(/^Kemi/)
    await press('Rename')
    type('Its name', ' ')
    await press('Save')
    expect(screen.getByRole('alert').textContent).toContain('Give it a name')
    type('Its name', 'Bola')
    await press('Save')
    expect(row(/^Bola/).getAttribute('aria-expanded')).toBe('true')
    expect(depositAddresses(WALLET)).toMatchObject([{ id: made.id, name: 'Bola' }])
    expect(document.activeElement).toBe(row(/^Rename/))
  })

  it('asks before it takes one off, says that it still works, and keeps showing what came in to it', async () => {
    const made = has()
    has({ name: 'Bola' })
    pay(made.id, '5')
    await open()
    await press(/^Kemi/)
    await press('Take off the list')
    expect(text()).toContain('The address can still be paid, and the money still comes to your wallet.')
    await press('Keep it')
    expect(depositAddresses(WALLET)).toHaveLength(2)
    await press('Take off the list')
    await press('Take it off')
    expect(depositAddresses(WALLET)).toMatchObject([{ name: 'Bola' }])
    expect(screen.queryByRole('button', { name: /^Kemi/ })).toBeNull()
    expect(screen.getByRole('region', { name: 'Paid to an address that is not on this list' }).textContent).toContain('5 USDC')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Your addresses' }))
  })
})

describe('looking for payments', () => {
  it('sees one come in by itself, and says so', async () => {
    const made = has({ asset: 'USDC', amount: '5' })
    await open()
    expect(row(/^Kemi/).textContent).toContain('Waiting')
    pay(made.id, '5')
    await later(6_000)
    expect(row(/^Kemi/).textContent).toContain('Paid')
    expect(screen.getByRole('status').textContent).toBe('5 USDC came in for Kemi.')
    // All is paid: nothing more to wait for.
    const before = chain.looks
    await later(60_000)
    expect(chain.looks).toBe(before)
    expect(text()).toContain('Every address has what it asked for.')
  })

  it('never asks more than once in 6 seconds by itself, whatever else happens', async () => {
    has()
    await open()
    expect(chain.looks).toBe(1)
    // Another address is made, and the tab is left and shown again.
    await press('New address')
    type('Who or what is it for?', 'Bola')
    await press('Make address')
    document.dispatchEvent(new Event('visibilitychange'))
    await later(5_900)
    expect(chain.looks).toBe(1)
    await later(200)
    expect(chain.looks).toBe(2)
    await later(30_000)
    expect(chain.looks).toBe(7)
    await press('Look again')
    expect(chain.looks).toBe(8)
  })

  it('stops while the page is hidden, and goes on when it is seen', async () => {
    has()
    await open()
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await later(120_000)
    expect(chain.looks).toBe(1)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await later()
    expect(chain.looks).toBe(2)
  })

  it('shows what was seen before while the network is down, says so, and asks less often', async () => {
    const made = has({ asset: 'USDC', amount: '25' })
    pay(made.id, '10')
    const { unmount } = await open()
    unmount()
    chain.down = true
    chain.looks = 0
    await open()
    await later(5_000)
    expect(screen.getByRole('alert').textContent).toContain('The network did not answer just now.')
    expect(row(/^Kemi/).textContent).toContain('Part paid')
    // Three tries for each look, and longer and longer between looks: far from 20 looks in two minutes.
    await later(120_000)
    expect(chain.looks).toBeLessThanOrEqual(15)
    chain.down = false
    await press('Look again')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says once that some of the time is forgotten', async () => {
    has()
    const { unmount } = await open()
    unmount()
    const key = Object.keys(localStorage).find((one) => one.includes(':seen:'))!
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), forgotten: { from: 1, to: 9 } }))
    const second = await open()
    expect(text()).toContain('Veil did not look here for more than 7 days')
    await press('OK')
    expect(text()).not.toContain('Veil did not look here')
    second.unmount()
    await open()
    expect(text()).not.toContain('Veil did not look here')
  })
})

describe('keeping the list', () => {
  const read = async (content: string) => {
    fireEvent.change(screen.getByLabelText('A saved list of deposit addresses'), { target: { files: [{ text: async () => content }] } })
    await later()
  }

  it('does not say that an old payment arrives when its address is read back', async () => {
    const [ada, bola] = [has({ fromLedger: 95 }), has({ name: 'Bola', fromLedger: 90 })]
    const { text: saved } = depositListFile(WALLET)
    pay(ada.id, '5')
    takeOffDepositAddress(WALLET, ada.id)
    await open()
    expect(screen.getByRole('region', { name: 'Paid to an address that is not on this list' })).toBeTruthy()
    await read(saved)
    await later(10)
    expect(row(/^Kemi/).textContent).toContain('Came in')
    expect(text()).not.toContain('came in for Kemi')
    // What comes after that is said, for any of them.
    await later(6_000)
    pay(bola.id, '2')
    await later(6_000)
    expect(document.querySelector('.veil-toast')!.textContent).toMatch(/^2\sUSDC came in for Bola\.$/)
  })

  it('is saved to a file that brings the addresses back', async () => {
    const made = has({ asset: 'USDC', amount: '5', note: 'Cakes' })
    let blob: Blob | undefined
    Object.assign(URL, { createObjectURL: (one: Blob) => ((blob = one), 'blob:list'), revokeObjectURL: jest.fn() })
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const { unmount } = await open()
    await press('Save to a file')
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toMatch(/^veil-deposit-addresses-testnet-.*\.json$/)
    const content = await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.readAsText(blob!)
      void jest.advanceTimersByTimeAsync(100)
    })
    unmount()
    forgetDeposits()
    localStorage.clear()
    walletSession.setItem('invisible_wallet_address', WALLET)

    await open()
    expect(screen.getByRole('form', { name: 'Make your first address' })).toBeTruthy()
    await read(content)
    expect(text()).toContain('Added 1 address.')
    expect(depositAddresses(WALLET)).toEqual([made])
    expect(row(/^Kemi/)).toBeTruthy()
    await read(content)
    expect(text()).toContain('Nothing to add. 1 was here already.')
    await read('{"a":1}')
    expect(text()).toContain('This is not a list of deposit addresses that Veil saved.')
  })

  it('warns when this browser did not store it', async () => {
    await open()
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    type('Who or what is it for?', 'Kemi')
    await press('Make address')
    expect(row(/^Kemi/)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('This browser did not store your list.')
  })

  it('does not call the list lost when it is the payments that were not stored', async () => {
    const made = has()
    const real = Storage.prototype.setItem
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.includes(':seen:')) throw new DOMException('full', 'QuotaExceededError')
      real.call(this, key, value)
    })
    pay(made.id, '5')
    await open()
    expect(row(/^Kemi/).textContent).toContain('Came in')
    expect(text()).toContain('Veil cannot keep every payment on this device.')
    expect(text()).not.toContain('did not store your list')
  })
})

describe('who may use it', () => {
  it('sends a locked wallet to the lock screen', async () => {
    sessionStorage.clear()
    await open()
    expect(router.replace).toHaveBeenCalledWith('/lock')
  })

  // Breaks: somebody who only wants to read what this is must make a wallet for real money first.
  it('says on mainnet what it is to a visitor with no wallet, and offers a wallet or test money', async () => {
    chosenNetwork.name = 'mainnet'
    sessionStorage.clear()
    await open()
    expect(text()).toContain(LEAD)
    const make = screen.getByRole('link', { name: 'Make a wallet' })
    expect(make.getAttribute('href')).toBe('/lock')
    expect(expectTheExample().compareDocumentPosition(make)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(text()).toContain('it is for real money')
    expect(screen.getByRole('button', { name: 'Try it with test money' })).toBeTruthy()
    expect(screen.queryByRole('form')).toBeNull()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('sends a locked wallet to the lock screen on mainnet too', async () => {
    chosenNetwork.name = 'mainnet'
    sessionStorage.clear()
    walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
    await open()
    expect(router.replace).toHaveBeenCalledWith('/lock')
  })

  it('offers the test network alone where mainnet is closed', async () => {
    mockOpen.onMainnet = false
    chosenNetwork.name = 'mainnet'
    await open()
    expect(text()).toContain('It works on the test network for now')
    expect(screen.getByRole('button', { name: 'Try it with test money' })).toBeTruthy()
    expect(screen.queryByRole('form')).toBeNull()
    expect(router.replace).not.toHaveBeenCalled()
  })
})
