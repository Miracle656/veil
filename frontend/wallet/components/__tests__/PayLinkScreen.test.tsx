/**
 * A pay link (app/pay/[address]) as somebody without a wallet uses it. What came
 * in and the payment itself are stand-ins, which lib's own tests cover; reading
 * the link and adding up what came in are the real thing.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })
// lib/network reads this as it loads: the visitor has a Veil wallet of their own, and it is on mainnet. The links are for testnet.
localStorage.setItem('veil_network', 'mainnet')

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

jest.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }: { value: string }) => jest.requireActual('react').createElement('i', { 'data-qr': value }),
}))
jest.mock('../../lib/muxedDeposits', () => ({ ...jest.requireActual('../../lib/muxedDeposits'), watchDeposits: jest.fn() }))
jest.mock('../../lib/payWithTestMoney', () => ({ payWithTestMoney: jest.fn(), testMoneyFor: jest.fn() }))
const mockSwitch = jest.fn((_to: string, _page?: string) => true)
jest.mock('../../lib/network', () => ({ ...jest.requireActual('../../lib/network'), setActiveNetwork: (to: string, page?: string) => mockSwitch(to, page) }))
jest.mock('../../lib/rpcAsk', () => ({ ...jest.requireActual('../../lib/rpcAsk'), ask: jest.fn() }))

import { encodeMuxedContract } from '@veil/muxed-contract'

import PayPage, { generateMetadata } from '../../app/pay/[address]/page'
import { PayScreen } from '../deposit/pay/PayScreen'
import { SLOW_MS } from '../deposit/pay/PayState'
import { readHandOver } from '../../lib/depositToPay'
import { depositAssets, type AskedFor, type DepositAsset } from '../../lib/depositAddresses'
import { watchDeposits, type DepositsWatched, type MuxedDeposit } from '../../lib/muxedDeposits'
import { payWithTestMoney, testMoneyFor, type TestMoney, type TestPayStep } from '../../lib/payWithTestMoney'
import { getNetworkName } from '../../lib/network'
import { depositsPaidIn, depositsPaidText, rememberPaid, settlePaid } from '../../lib/depositsPaid'
import { ask } from '../../lib/rpcAsk'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import { LOOK_FOR_MS } from '../deposit/pay/usePayments'
import { LATE_MS } from '../deposit/pay/useTestPayment'

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 9))
const ID = 104n
const ADDRESS = encodeMuxedContract(WALLET, ID)
const PAYER = Keypair.random().publicKey()
const XLM = 10_000_000n
const hashOf = (n: number) => n.toString(16).padStart(64, '0')

// ── The reader, told by the test what came in ──────────────────────────────

const watch = watchDeposits as jest.Mock
const watching = () => watch.mock.calls.filter(([{ signal }]) => !signal.aborted)
const read = (deposits: MuxedDeposit[] = [], more: Partial<DepositsWatched> = {}) =>
  act(async () => {
    for (const [, onChange] of watching()) onChange({ deposits, upToDate: true, forgotten: null, ...more })
  })
const came = (n: number, amount: bigint, asset: DepositAsset = 'XLM', id = ID): MuxedDeposit => ({
  eventId: `000${n}-1`, txHash: hashOf(n), ledger: 100 + n, at: '2026-12-23T07:05:00Z', from: PAYER, to: WALLET, asset, amount, id: id.toString(),
})

// ── The payment, which the test ends as it likes ───────────────────────────

const pays = payWithTestMoney as jest.Mock
interface Payment { step: (step: TestPayStep) => Promise<void>; done: (hash: string) => Promise<void>; fails: (error: Error) => Promise<void>; signal: AbortSignal; money: TestMoney; address: string }
const payment = (n = 0): Payment => {
  const [, address, money, { signal, onStep }] = pays.mock.calls[n]
  const { resolve, reject } = ends[n]
  return {
    address, money, signal,
    step: (step) => act(async () => onStep(step)),
    done: (hash) => act(async () => resolve({ ...money, hash, from: PAYER })),
    fails: (error) => act(async () => reject(error)),
  }
}
let ends: { resolve: (paid: unknown) => void; reject: (error: Error) => void }[] = []

/** The page as Next gives it: the link's parts as they were written. */
async function open(query: Record<string, string | string[]> = {}, address = ADDRESS) {
  const page = await PayPage({ params: Promise.resolve({ address }), searchParams: Promise.resolve({ n: 'testnet', ...query }) })
  let view!: ReturnType<typeof render>
  await act(async () => { view = render(page) })
  return view
}
const button = (name: string | RegExp) => screen.queryByRole('button', { name })
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const heading = () => screen.getByRole('heading', { level: 1 }).textContent!.replace(/\s+/g, ' ').trim()
const show = (state: 'visible' | 'hidden') => act(async () => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
})

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  localStorage.clear()
  ends = []
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  watch.mockImplementation(() => new Promise(() => {}))
  pays.mockImplementation(() => new Promise((resolve, reject) => { ends.push({ resolve, reject }) }))
  ;(testMoneyFor as jest.Mock).mockImplementation(async (_: string, { asset, amount }: AskedFor) => ({ asset: asset ?? 'XLM', amount: amount ?? 10n * XLM }))
  ;(ask as jest.Mock).mockReset()
})
afterEach(() => { jest.useRealTimers() })

const INVOICE = { asset: 'XLM', amount: '12.5', for: 'Invoice 104', from: '6396400' }

describe('what it says first', () => {
  it('names the amount, the network, the note and the whole address, and looks from the ledger in the link', async () => {
    const { container } = await open(INVOICE)
    await read()
    expect(heading()).toBe('Pay 12.5 XLM')
    expect(screen.getAllByText('Test network')).toHaveLength(2)
    expect(screen.getByText('Invoice 104').tagName).toBe('Q')
    expect(container.querySelector('.veil-address')!.textContent).toBe(ADDRESS)
    expect(container.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(ADDRESS)
    expect(watch.mock.calls[0][0]).toMatchObject({ network: 'testnet', contract: WALLET, firstLedger: 6396400 })
    // Nothing of the wallet: no menu, and no way in.
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByText(/passkey to|unlock|sign in/i)).toBeNull()
  })

  it('offers to pay only once it knows that nothing came in', async () => {
    await open(INVOICE)
    expect(screen.getByRole('heading', { name: 'Looking for the payment' })).toBeTruthy()
    expect(button(/test money/)).toBeNull()
    await read([], { upToDate: false })
    expect(screen.getByRole('heading', { name: 'The network does not answer' })).toBeTruthy()
    expect(button(/test money/)).toBeNull()
    await read()
    expect(screen.getByRole('heading', { name: 'Waiting for the payment' })).toBeTruthy()
    expect(button('Pay with test money')).toBeTruthy()
  })

  // Breaks: somebody opens the link again after paying it, and scans the QR before the page has found the payment.
  it('shows no address, no QR and no command before it knows whether it was paid', async () => {
    const { container } = await open(INVOICE)
    const nothingToPayWith = () => {
      expect(container.querySelector('[data-qr], .veil-address, code')).toBeNull()
      expect(container.innerHTML).not.toContain(ADDRESS)
      expect(button(/^Copy/)).toBeNull()
    }
    nothingToPayWith()
    await read([], { upToDate: false })
    nothingToPayWith()
    await read([came(1, 125_000_000n)])
    nothingToPayWith()
  })

  // Breaks: somebody who paid it all in two parts pays the second again, because the page has found only the first so far.
  it('offers to pay the rest only once it has looked to the end', async () => {
    await open(INVOICE)
    await read([came(1, 5n * XLM)], { upToDate: false })
    expect(screen.getByRole('heading', { name: 'Part paid' })).toBeTruthy()
    expect(screen.getByText(/still looking, so more may have come in/)).toBeTruthy()
    expect(button(/test money/)).toBeNull()
    await read([came(1, 5n * XLM)])
    expect(screen.queryByText(/still looking/)).toBeNull()
    expect(button('Pay the rest with test money')).toBeTruthy()
  })

  it('offers test money at once where no amount is asked for, as such an address can always be paid again', async () => {
    const { container } = await open({ asset: 'XLM' })
    expect(screen.getByRole('heading', { name: 'Looking for what came in so far' })).toBeTruthy()
    expect(screen.getByText(/can be paid again, so you need not wait/)).toBeTruthy()
    expect(container.querySelector('[data-qr]')).toBeNull()
    await press('Pay with test money')
    await read([came(1, 5n * XLM)])
    await payment().step('paying')
    await payment().done(hashOf(2))
    await read([came(1, 5n * XLM), came(2, 10n * XLM)])
    expect(screen.getByText(/Your test payment came in/)).toBeTruthy()
    expect(pays).toHaveBeenCalledTimes(1)
  })

  it('waits for the answer with real money, though no amount is asked for', async () => {
    await open({ n: 'mainnet', asset: 'XLM' })
    expect(button(/test money/)).toBeNull()
    expect(screen.queryByText(/you need not wait/)).toBeNull()
  })

  it('does not say of an address that is made to be paid again that it must not have been paid', async () => {
    const { container } = await open({ asset: 'XLM' })
    expect(container.querySelector('[data-qr]')).toBeNull()
    expect(screen.getByText('The address and its QR come here once this page knows what came in so far.')).toBeTruthy()
    await read([came(1, 5n * XLM)])
    expect(container.querySelector('[data-qr]')).toBeTruthy()
  })

  it('goes by the network in the link, whatever the visitor’s own wallet is on', async () => {
    expect(getNetworkName()).toBe('mainnet')
    await open(INVOICE)
    await read([came(1, 125_000_000n)])
    expect(watch.mock.calls[0][0].network).toBe('testnet')
    expect(screen.getByRole('link', { name: 'Transaction' }).getAttribute('href')).toBe(`https://stellar.expert/explorer/testnet/tx/${hashOf(1)}`)
  })

  it('gives a command that sends exactly what was asked for, to that address', async () => {
    const { container } = await open({ asset: 'USDC', amount: '0.0000001' })
    await read()
    const usdc = depositAssets('testnet').find(({ code }) => code === 'USDC')!.contract
    expect(container.querySelector('code')!.textContent).toBe(
      `stellar contract invoke --network testnet --source-account YOUR_KEY --id ${usdc} -- transfer --from YOUR_KEY --to ${ADDRESS} --amount 1`,
    )
  })

  it('copies the bare address, and says when the browser does not let it', async () => {
    const writeText = jest.fn(async (_: string) => {})
    Object.assign(navigator, { clipboard: { writeText } })
    await open(INVOICE)
    await read()
    await press('Copy address')
    expect(writeText).toHaveBeenCalledWith(ADDRESS)
    expect(button('Copied')).toBeTruthy()
    act(() => { jest.advanceTimersByTime(3_000) })
    writeText.mockRejectedValueOnce(new Error('no'))
    await press('Copy address')
    expect(button('Select it and copy it')).toBeTruthy()
  })
})

describe('a link that was changed or damaged', () => {
  const last = ADDRESS.at(-1) === 'A' ? 'B' : 'A'
  it.each<[string, Record<string, string | string[]>, string, RegExp]>([
    ['one letter of the address', INVOICE, ADDRESS.slice(0, -1) + last, /address in this link is not right/],
    ['the wallet’s plain address', INVOICE, WALLET, /address in this link is not right/],
    ['script for an address', INVOICE, '%3Cscript%3Ealert(1)%3C%2Fscript%3E', /address in this link is not right/],
    ['mainnet', { ...INVOICE, n: 'mainnet' }, ADDRESS, /Do not pay it/],
    ['an unknown network', { ...INVOICE, n: 'futurenet' }, ADDRESS, /does not know/],
    ['another token', { ...INVOICE, asset: 'USDCC' }, ADDRESS, /Do not pay it/],
    ['an amount that is not one', { ...INVOICE, amount: '12,5' }, ADDRESS, /amount in this link is not right/],
    ['two amounts', { ...INVOICE, amount: ['12.5', '1250'] }, ADDRESS, /same thing twice/],
  ])('says so for %s, and offers nothing to pay', async (_, query, address, reason) => {
    const { container } = await open(query, address)
    expect(heading()).toBe('Nothing to pay here')
    expect(screen.getByRole('alert').textContent).toMatch(reason)
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(container.textContent).not.toMatch(/W[A-Z2-7]{20}|C[A-Z2-7]{20}|stellar contract|script/)
    expect(container.querySelector('[data-qr]')).toBeNull()
    expect(watch).not.toHaveBeenCalled()
  })

  it('shows a note as plain text, and leaves out one with characters that hide', async () => {
    const html = '<img src=x onerror=alert(1)><b>hi</b>'
    const { container, unmount } = await open({ ...INVOICE, for: html })
    expect(screen.getByText(html).tagName).toBe('Q')
    expect(container.querySelector('b, img[src="x"]')).toBeNull()
    unmount()
    await open({ ...INVOICE, for: 'Pay ‮000001 instead' })
    expect(screen.queryByText(/instead/)).toBeNull()
    expect(screen.getByText(/note in this link is not shown/)).toBeTruthy()
  })

  it('has a title that takes nothing from the link, and stays out of search engines', async () => {
    const said = (query: Record<string, string>) => generateMetadata({ searchParams: Promise.resolve(query) })
    const test = await said({ ...INVOICE, n: 'testnet' })
    expect(test.robots).toEqual({ index: false, follow: false })
    expect(test.title).toBe('A payment request on Stellar’s test network | Veil')
    // Breaks: a chat shows "test network" above a request for real money.
    const real = await said({ ...INVOICE, n: 'mainnet' })
    expect(JSON.stringify(real)).not.toMatch(/test network|Invoice/)
    expect(real.title).toBe('A payment request on Stellar | Veil')
  })
})

describe('what came in', () => {
  it('says Paid to whoever opens it later, with the transaction, and asks for no more', async () => {
    const { container } = await open(INVOICE)
    await read([came(1, 125_000_000n), came(2, 50n * XLM, 'XLM', 7n)])
    expect(heading()).toBe('Paid 12.5 XLM')
    const block = container.querySelector<HTMLElement>('.on-teal')!
    expect(within(block).getByRole('heading', { name: 'Paid' })).toBeTruthy()
    expect(within(block).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      `https://stellar.expert/explorer/testnet/account/${PAYER}`,
      `https://stellar.expert/explorer/testnet/tx/${hashOf(1)}`,
    ])
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(container.querySelector('code, [data-qr], .veil-address')).toBeNull()
    // Breaks: whoever opens the link again copies the address and pays it twice.
    expect(container.innerHTML).not.toContain(ADDRESS)
  })

  it('says how much is missing, and pays and commands the rest alone', async () => {
    const { container } = await open(INVOICE)
    await read([came(1, 5n * XLM)])
    expect(screen.getByText('7.5 XLM of 12.5 XLM is still to come.')).toBeTruthy()
    expect(container.querySelector('code')!.textContent).toMatch(/ --amount 75000000$/)
    await press('Pay the rest with test money')
    expect(payment().money).toEqual({ asset: 'XLM', amount: 75_000_000n })
  })

  it('says when more came in than was asked for', async () => {
    await open(INVOICE)
    await read([came(1, 125_000_000n), came(2, XLM)])
    expect(screen.getByText('That is 1 XLM more than was asked for.')).toBeTruthy()
  })

  it('shows money in another asset, and does not count it', async () => {
    await open(INVOICE)
    await read([came(1, 125_000_000n, 'USDC')])
    expect(heading()).toBe('Pay 12.5 XLM')
    expect(screen.getByText('12.5 USDC')).toBeTruthy()
    expect(screen.getByText(/does not count here/)).toBeTruthy()
  })

  it('never tells somebody that they paid an open address when it was another', async () => {
    const { container } = await open()
    await read([came(1, XLM), came(2, 2n * XLM, 'USDC')])
    expect(heading()).toBe('Pay any amount')
    expect(container.textContent).toContain('Somebody asks you for this payment.')
    expect(screen.getByRole('status').textContent!.replace(/\u00A0/g, ' ')).toBe('1 XLM and 2 USDC came in so far.')
    expect(screen.getByRole('heading', { name: 'Came in so far' })).toBeTruthy()
    expect(screen.getByText('This address can be paid again.')).toBeTruthy()
    expect(container.querySelector('.on-teal')).toBeNull()
    expect(container.querySelector('[data-qr]')).toBeTruthy()
    expect(button('Pay with test money')).toBeTruthy()
  })

  it('shows the visitor their own payment to an open address, and lets another go on beside it', async () => {
    const { container } = await open()
    await read([came(1, XLM)])
    await press('Pay with test money')
    await read([came(1, XLM), came(2, XLM)])
    expect(payment().signal.aborted).toBe(false)
    await payment().step('paying')
    await payment().done(hashOf(3))
    await read([came(1, XLM), came(2, XLM), came(3, 10n * XLM)])
    expect(container.querySelector('.on-teal')).toBeTruthy()
    expect(screen.getByText('Your test payment came in. This address can be paid again.')).toBeTruthy()
    expect(screen.getByText(/From the test account this page made/)).toBeTruthy()
    expect(button('Pay with test money')).toBeTruthy()
  })

  it('knows its own payment when it saw it come in before the sender heard of it', async () => {
    const { container } = await open()
    await read()
    await press('Pay with test money')
    await payment().step('paying')
    await read([came(3, 10n * XLM)])
    await payment().done(hashOf(3))
    expect(screen.getByText(/From the test account this page made/)).toBeTruthy()
    expect(container.querySelector('.on-teal')).toBeTruthy()
  })

  it('says that a payment to an open address failed, though others paid it', async () => {
    await open()
    await read([came(1, XLM)])
    await press('Pay with test money')
    await payment().fails(new Error('The test network gave no test money just now.'))
    expect(screen.getByRole('heading', { name: 'The test payment failed' })).toBeTruthy()
    expect(button('Try again')).toBeTruthy()
  })

  it('keeps a long amount from breaking in its digits, and a short one on one line', async () => {
    await open({ asset: 'USDC', amount: '1234567.1234567' })
    expect(screen.getByText('Asked for').nextElementSibling!.textContent).toBe('1,234,567.1234567 USDC')
    cleanup()
    await open(INVOICE)
    expect(screen.getByText('Asked for').nextElementSibling!.textContent).toBe('12.5\u00A0XLM')
  })

  it('does not take what came in for one link to the next', async () => {
    const at = (query: string) => <PayScreen address={ADDRESS} query={`n=testnet&asset=XLM&amount=12.5${query}`} />
    let view!: ReturnType<typeof render>
    await act(async () => { view = render(at('')) })
    await read([came(1, 125_000_000n)])
    expect(heading()).toBe('Paid 12.5 XLM')
    await act(async () => { view.rerender(at('&from=6396400')) })
    expect(screen.getByRole('heading', { name: 'Looking for the payment' })).toBeTruthy()
  })

  it('does not move somebody who is reading when the news comes', async () => {
    await open(INVOICE)
    await read()
    expect(document.activeElement).toBe(document.body)
    // Not even somebody who pressed the button and went on reading elsewhere.
    await press('Pay with test money')
    const about = screen.getByRole('link', { name: 'About Veil' })
    about.focus()
    await payment().done(hashOf(1))
    await read([came(1, 5n * XLM)])
    expect(screen.getByRole('heading', { name: 'Part paid' })).toBeTruthy()
    expect(document.activeElement).toBe(about)
  })

  it('says that payments of more than a week ago are not seen', async () => {
    await open(INVOICE)
    await read([], { forgotten: { from: 1, to: 2 } })
    expect(screen.getByText(/last 7 days/)).toBeTruthy()
  })
})

describe('looking', () => {
  it('stops while the page is hidden, and keeps what it saw', async () => {
    await open(INVOICE)
    await read([came(1, 5n * XLM)])
    await show('hidden')
    expect(watching()).toHaveLength(0)
    await show('visible')
    expect(watching()).toHaveLength(1)
    await read([])
    expect(screen.getByRole('heading', { name: 'Part paid' })).toBeTruthy()
    // Seen again, it still counts once.
    await read([came(1, 5n * XLM)])
    expect(screen.getByText(/7.5 XLM of 12.5 XLM/)).toBeTruthy()
  })

  it('waits to be asked after a long time', async () => {
    await open(INVOICE)
    await read()
    await act(async () => { jest.advanceTimersByTime(LOOK_FOR_MS) })
    expect(watching()).toHaveLength(0)
    await press('Look again')
    expect(watching()).toHaveLength(1)
    expect(screen.queryByText(/stopped looking/)).toBeNull()
  })

  it('stops when the page is left, and so does a payment that was not sent', async () => {
    const { unmount } = await open(INVOICE)
    await read()
    await press('Pay with test money')
    unmount()
    expect(watching()).toHaveLength(0)
    expect(payment().signal.aborted).toBe(true)
  })
})

describe('paying with Veil’s own Send', () => {
  const link = () => screen.queryByRole('link', { name: 'Pay with Veil' }) as HTMLAnchorElement | null
  const handedOver = () => readHandOver(new URL(link()!.href).searchParams)

  it('hands all of the link over, once it knows that nothing came in', async () => {
    await open(INVOICE)
    // Breaks: somebody pays an invoice that was paid already.
    expect(link()).toBeNull()
    expect((button('Pay with Veil') as HTMLButtonElement).disabled).toBe(true)
    await read()
    expect(new URL(link()!.href).pathname).toBe('/send')
    expect(handedOver()).toMatchObject({ ok: true, address: ADDRESS, network: 'testnet', asset: 'XLM', amount: 125_000_000n, note: 'Invoice 104', fromLedger: 6396400 })
  })

  it('hands over the rest alone when some of it came in, and nothing when all of it did', async () => {
    await open(INVOICE)
    await read([came(1, 5n * XLM)])
    expect(handedOver()).toMatchObject({ amount: 125_000_000n, rest: 75_000_000n })
    await read([came(1, 5n * XLM), came(2, 75_000_000n)])
    expect(link()).toBeNull()
    expect(button('Pay with Veil')).toBeNull()
  })

  // Breaks: a wallet that is on mainnet opens Send there, for an address on the test network.
  it('goes to the link’s own network first, and says so when the browser does not let it', async () => {
    await open(INVOICE)
    await read()
    mockSwitch.mockReturnValueOnce(false)
    await act(async () => { fireEvent.click(link()!) })
    const { pathname, search } = new URL(link()!.href)
    expect(mockSwitch.mock.calls).toEqual([['testnet', pathname + search]])
    expect(screen.getByRole('alert').textContent).toMatch(/did not let Veil keep the change/)
  })

  // Breaks: the test account pays it and the wallet pays it once more.
  it('waits while the page pays with test money', async () => {
    const { container } = await open(INVOICE)
    await read()
    expect(container.querySelector('[data-qr]')).toBeTruthy()
    await press('Pay with test money')
    expect(link()).toBeNull()
    expect(container.querySelector('[data-qr], .veil-address, code')).toBeNull()
    await payment().done(hashOf(5))
    expect(link()).toBeNull()
    expect(container.querySelector('[data-qr], .veil-address, code')).toBeNull()
    expect((button('Pay with Veil') as HTMLButtonElement).disabled).toBe(true)
  })

  describe('a moment ago', () => {
    const mine = hashOf(7)
    const paidHere = () => rememberPaid({ network: 'testnet', address: ADDRESS, hash: mine, asset: 'XLM', amount: 125_000_000n, until: Math.floor(Date.now() / 1000) + 60 })

    // Breaks: 10 XLM are paid for a request of 5, by somebody whose connection dropped.
    it('is not offered again before it is known what became of it', async () => {
      paidHere()
      ;(ask as jest.Mock).mockResolvedValue({ status: 'NOT_FOUND', latestLedgerCloseTime: '1' })
      await open(INVOICE)
      await read()
      expect(screen.getByRole('heading', { name: 'Your payment is not confirmed yet' })).toBeTruthy()
      expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(mine)
      expect(button(/test money/)).toBeNull()
      expect(link()).toBeNull()
      expect((button('Pay with Veil') as HTMLButtonElement).disabled).toBe(true)

      // Its time is over, by the network's own clock.
      ;(ask as jest.Mock).mockResolvedValue({ status: 'NOT_FOUND', latestLedgerCloseTime: String(Math.floor(Date.now() / 1000) + 600) })
      await act(async () => { await jest.advanceTimersByTimeAsync(5_000) })
      expect(link()).toBeTruthy()
      expect(button('Pay with test money')).toBeTruthy()
    })

    it('and in a ledger, is waited for until the page has seen it, also where more can come', async () => {
      paidHere()
      settlePaid(mine, 'landed')
      await open({ asset: 'XLM' })
      await read()
      expect(screen.getByRole('heading', { name: 'Your payment went through' })).toBeTruthy()
      expect(link()).toBeNull()
      await read([came(7, 125_000_000n)])
      expect(screen.queryByRole('heading', { name: 'Your payment went through' })).toBeNull()
      expect(link()).toBeTruthy()
    })

    it('is known to have gone through once the page has seen it', async () => {
      paidHere()
      ;(ask as jest.Mock).mockResolvedValue({ status: 'NOT_FOUND', latestLedgerCloseTime: '1' })
      await open(INVOICE)
      await read([came(7, 125_000_000n)])
      expect(heading()).toBe('Paid 12.5 XLM')
      expect(depositsPaidIn(depositsPaidText())).toMatchObject([{ hash: mine, is: 'landed' }])
    })
  })

  // Breaks: on a slow connection nothing answers the press.
  it('says that it opens Send, and what it does to a wallet that is on mainnet', async () => {
    localStorage.setItem('invisible_wallet_address_mainnet', WALLET)
    await open(INVOICE)
    await read()
    expect(screen.getByText(/Your Veil is on mainnet now\. This moves it to the test network/)).toBeTruthy()
    expect((screen.getByRole('link', { name: /Have a Veil wallet/ }) as HTMLAnchorElement).hash).toBe(`#${link()!.closest('section')!.id}`)
    await act(async () => { fireEvent.click(link()!) })
    expect(screen.getByRole('link', { name: 'Opening Send…' })).toBeTruthy()
  })

  it('no longer says that Veil cannot', async () => {
    const { container } = await open(INVOICE)
    await read()
    expect(container.textContent).not.toMatch(/Veil’s own Send/)
    expect(container.textContent).toMatch(/Exchanges, xBull and Albedo cannot yet/)
  })
})

describe('paying with test money', () => {
  const start = async (query: Record<string, string> = INVOICE) => {
    const view = await open(query)
    await read()
    return view
  }
  const step = () => document.querySelector('[aria-current="step"]')?.textContent

  it('pays once for two presses, says each step, and is paid only when it came in', async () => {
    await start()
    const pay = screen.getByRole('button', { name: 'Pay with test money' })
    await act(async () => { fireEvent.click(pay); fireEvent.click(pay) })
    expect(pays).toHaveBeenCalledTimes(1)
    expect(payment()).toMatchObject({ address: ADDRESS, money: { asset: 'XLM', amount: 125_000_000n } })
    expect(document.activeElement!.textContent).toBe('Paying with test money')
    expect(step()).toContain('Make a test account')
    await payment().step('paying')
    expect(step()).toContain('Send the payment')
    expect(screen.queryByText(/Buy test USDC/)).toBeNull()

    await payment().done(hashOf(5))
    expect(step()).toContain('See it come in')
    expect(heading()).toBe('Pay 12.5 XLM')
    expect(button(/test money/)).toBeNull()

    await read([came(5, 125_000_000n)])
    expect(heading()).toBe('Paid 12.5 XLM')
    expect(document.activeElement!.textContent).toBe('Paid')
    expect(screen.getByText(/From the test account this page made/)).toBeTruthy()
  })

  it('tells a screen reader what the page is doing, and not what to do', async () => {
    await start()
    await press('Pay with test money')
    expect(screen.getByRole('status').textContent).toBe('Making a test account.')
    await payment().step('paying')
    expect(screen.getByRole('status').textContent).toBe('Sending the payment.')
    await payment().done(hashOf(5))
    expect(screen.getByRole('status').textContent).toBe('Sent. Waiting to see it come in.')
  })

  it.each<[string, () => Promise<unknown>]>([
    ['it takes long', () => act(async () => { jest.advanceTimersByTime(SLOW_MS) })],
    ['the network does not answer', async () => { await read([], { upToDate: false }); await act(async () => { jest.advanceTimersByTime(1) }) }],
  ])('asks not to load the page again when %s', async (_, happens) => {
    await start()
    await press('Pay with test money')
    expect(screen.getByText(/about 15 seconds/)).toBeTruthy()
    await happens()
    expect(screen.getByText(/do not load it again/).getAttribute('aria-live')).toBe('polite')
    expect(screen.queryByText(/about 15 seconds/)).toBeNull()
  })

  it('has a step more for USDC', async () => {
    await start({ asset: 'USDC', amount: '5' })
    await press('Pay with test money')
    await payment().step('buying')
    expect(step()).toContain('Buy test USDC')
    expect(document.querySelectorAll('.veil-paylink__steps > li')).toHaveLength(4)
  })

  it('says so when it went through and is not seen for long, and does not offer to pay again', async () => {
    await start()
    await press('Pay with test money')
    await payment().done(hashOf(5))
    await act(async () => { jest.advanceTimersByTime(LATE_MS) })
    expect(screen.getByText(/You need not pay again/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /Stellar’s ledger/ }).getAttribute('href')).toContain(hashOf(5))
    expect(button(/test money|Try again/)).toBeNull()
  })

  it('says why it failed, and tries again only when it is pressed', async () => {
    await start()
    await press('Pay with test money')
    await payment().fails(new Error('The test network gave no test money just now. Nothing was paid. Try again in a moment.'))
    expect(screen.getByText(/gave no test money/, { selector: '.veil-text' })).toBeTruthy()
    expect(document.activeElement!.textContent).toBe('The test payment failed')
    await act(async () => { jest.advanceTimersByTime(120_000) })
    expect(pays).toHaveBeenCalledTimes(1)
    await press('Try again')
    expect(pays).toHaveBeenCalledTimes(2)
    expect(step()).toContain('Make a test account')
  })

  it('does not show a person the browser’s own words for an error', async () => {
    await start()
    await press('Pay with test money')
    await payment().fails(new TypeError('x is not a function'))
    expect(document.body.textContent).not.toMatch(/not a function/)
    expect(screen.getByText(/Something went wrong/, { selector: '.veil-text' })).toBeTruthy()
  })

  it('offers no second payment while the first may have gone through', async () => {
    const until = 2_000
    const answer = ask as jest.Mock
    // This device's clock is far past the last moment. Only the network's own counts.
    answer.mockResolvedValue({ status: 'NOT_FOUND', latestLedgerCloseTime: String(until) })
    await start()
    await press('Pay with test money')
    await payment().step('paying')
    await payment().fails(new UnconfirmedTransactionError('…', hashOf(5), until))
    expect(screen.getByRole('heading', { name: 'It may have gone through' })).toBeTruthy()
    expect(button(/test money|Try again/)).toBeNull()
    expect(answer.mock.calls[0].slice(1, 3)).toEqual(['getTransaction', { hash: hashOf(5) }])

    answer.mockRejectedValueOnce(new Error('no answer'))
    await act(async () => { await jest.advanceTimersByTimeAsync(10_000) })
    expect(button(/test money|Try again/)).toBeNull()

    answer.mockResolvedValue({ status: 'NOT_FOUND', latestLedgerCloseTime: String(until + 1) })
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByText(/can no longer go through. Nothing was paid/, { selector: '.veil-text' })).toBeTruthy()
    expect(button('Try again')).toBeTruthy()
    expect(pays).toHaveBeenCalledTimes(1)
  })

  it('is paid when the payment nobody confirmed came in after all', async () => {
    ;(ask as jest.Mock).mockResolvedValue({ status: 'SUCCESS' })
    await start()
    await press('Pay with test money')
    await payment().fails(new UnconfirmedTransactionError('…', hashOf(5), 2_000))
    expect(step()).toContain('See it come in')
    await read([came(5, 125_000_000n)])
    expect(heading()).toBe('Paid 12.5 XLM')
  })

  it('stops before it sends when somebody else pays first, and not once it is sent', async () => {
    await start()
    await press('Pay with test money')
    await read([came(1, 125_000_000n)])
    expect(payment().signal.aborted).toBe(true)
    await payment().fails(new DOMException('Stopped.', 'AbortError') as unknown as Error)
    expect(heading()).toBe('Paid 12.5 XLM')
    expect(screen.getByText(/test account sent nothing/)).toBeTruthy()
  })

  it('goes on once the payment is being sent', async () => {
    await start()
    await press('Pay with test money')
    await payment().step('paying')
    await read([came(1, XLM)])
    expect(payment().signal.aborted).toBe(false)
  })

  it('has no button where a test account cannot pay, and says why', async () => {
    ;(testMoneyFor as jest.Mock).mockResolvedValue(null)
    await start({ asset: 'EURC', amount: '5' })
    expect(button(/test money/)).toBeNull()
    expect(screen.getByText(/cannot get test EURC by itself/)).toBeTruthy()
  })
})
