/**
 * Send (app/send) with a deposit address: what the field takes, what is said, and
 * what is signed. The real code from the form to the bytes, behind a stand-in for
 * testnet's RPC. SendScreen.test.tsx has the other addresses.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Address, Keypair, Networks, StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: jest.fn() }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))
// A wallet that is not on chain yet, as each new one is.
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getDeploymentState: async () => 'undeployed' }))
const mockOn: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
const mockSwitch = jest.fn((_to: string, _page?: string) => true)
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetworkName: () => mockOn.name, setActiveNetwork: (to: string, page?: string) => mockSwitch(to, page) }
})
const horizon = { loadAccount: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import { encodeMuxedContract } from '@veil/muxed-contract'

import SendPage from '../../app/send/page'
import { depositAssets, makeDepositAddress } from '../../lib/depositAddresses'
import { issuerOf, readHandOver } from '../../lib/depositToPay'
import { depositsPaidIn, depositsPaidText, rememberPaid } from '../../lib/depositsPaid'
import { writePending } from '../../lib/connectWindow'
import { CONNECT_APPS } from '../../lib/connect'
import { FIRST_SPEND_LIMITATION_MESSAGE } from '../../lib/platformLimitation'
import { fetchPlatformFee } from '../../lib/platformFee'
import { walletLocal, walletSession } from '../../lib/walletStorage'
import { paymentEvent, rpcAnswer, type PaymentEvent } from '../../lib/__tests__/fixtures/depositEvents'
import { accountEntry, json, muxedIn, readSent, simulateTransfer, times } from '../../lib/__tests__/fixtures/testnetPayment'

const spending = Keypair.random()
const OWN = StrKey.encodeContract(Buffer.alloc(32, 1))
const SHOP = StrKey.encodeContract(Buffer.alloc(32, 9))
const W = encodeMuxedContract(SHOP, 104n)
const FRIEND = Keypair.random().publicKey()
const LINK = `https://app.useveilapp.xyz/pay/${W}?n=testnet&asset=XLM&amount=5&for=Invoice+104&from=77`
const xlm = { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }
const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuerOf('USDC', 'testnet'), balance: '100.0000000' }
const aqua = { asset_type: 'credit_alphanum4', asset_code: 'AQUA', asset_issuer: FRIEND, balance: '9.0000000' }

const net = { sent: [] as Buffer[], asked: [] as string[], status: 'PENDING', looked: 'SUCCESS', closed: undefined as number | undefined, cameIn: [] as PaymentEvent[], silent: false }
/** The address in the browser as the payment was sent. */
const addressWhenSent: string[] = []
async function network(_url: string, init: { body: string }) {
  const { method, params } = JSON.parse(init.body)
  if (method === 'getEvents') return net.silent ? json({}, 503) : rpcAnswer(init.body, net.cameIn, 100)
  net.asked.push(method)
  if (method === 'getNetwork') return json({ result: { passphrase: Networks.TESTNET } })
  if (method === 'getLedgerEntries') return json({ result: { entries: [{ xdr: accountEntry(params.keys[0]) }] } })
  if (method === 'simulateTransaction') return json({ result: simulateTransfer(params.transaction) })
  if (method === 'sendTransaction') {
    net.sent.push(Buffer.from(params.transaction, 'base64'))
    addressWhenSent.push(window.location.search)
    if (net.status === 'lost') throw new TypeError('Failed to fetch')
    return json({ result: { status: net.status } })
  }
  return json({ result: { status: net.looked, latestLedgerCloseTime: net.closed } })
}

const holds = (...balances: object[]) =>
  horizon.loadAccount.mockImplementation(async () => ({ balances, subentry_count: 1, num_sponsoring: 0, num_sponsored: 0 }))
const passkey = jest.fn()

// As a new browser has it: it gives back a promise.
const intoView = jest.fn(async () => {})
HTMLElement.prototype.scrollIntoView = intoView as never
const complaints = jest.spyOn(console, 'error')

beforeEach(() => {
  intoView.mockClear()
  complaints.mockClear()
  localStorage.clear()
  sessionStorage.clear()
  mockOn.name = 'testnet'
  mockSwitch.mockClear()
  Object.assign(net, { sent: [], asked: [], status: 'PENDING', looked: 'SUCCESS', closed: undefined, cameIn: [], silent: false })
  addressWhenSent.length = 0
  global.fetch = network as unknown as typeof fetch
  walletSession.setItem('invisible_wallet_address', OWN)
  walletSession.setItem('veil_signer_secret', spending.secret())
  walletLocal.setItem('invisible_wallet_key_id', btoa('a passkey'))
  passkey.mockReset().mockResolvedValue({})
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: passkey } })
  ;(fetchPlatformFee as jest.Mock).mockReset().mockResolvedValue(null)
  horizon.loadAccount.mockReset()
  // USDC first, as Horizon gives it: a form that is not told otherwise pays in that.
  holds(usdc, xlm)
})

const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement
const to = () => field(/^To$/)
const amount = () => field(/^Amount in/)
const type = (input: HTMLInputElement, value: string) => act(async () => { fireEvent.change(input, { target: { value } }) })
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const text = () => document.body.textContent!.replace(/ /g, ' ')
const row = (name: string) => screen.getByText(name).nextElementSibling!.textContent!.replace(/ /g, ' ')
const heading = (name: string) => screen.findByRole('heading', { name }, { timeout: 3_000 })

async function openSend(query = '') {
  window.history.replaceState(null, '', `/send${query}`)
  await act(async () => { render(<SendPage />) })
  await screen.findByText(/available/)
}
async function toCheck() {
  await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
  await act(async () => { fireEvent.click(button(/^Review/)) })
  await heading('Check it, then sign')
  await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
}
async function pay() {
  await toCheck()
  await act(async () => { fireEvent.click(button('Confirm & sign')) })
}
/** What was signed: [amount, asset, who]. */
function paid(address = W) {
  expect(net.sent).toHaveLength(1)
  const { digest, tx } = readSent(net.sent[0], address, spending.publicKey())
  const call = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract()
  const token = Address.fromScAddress(call.contractAddress()).toString()
  const [from, wallet, units] = call.args().map(scValToNative)
  expect(from).toBe(spending.publicKey())
  expect(times(net.sent[0], muxedIn(address))).toBe(2)
  return { digest, what: [units, depositAssets('testnet').find((one) => one.contract === token)!.code, wallet] }
}

describe('a pay link in the field', () => {
  it('fills in the address, the asset and the amount, says what it is, and is paid with its number', async () => {
    await openSend()
    await type(to(), ` Hello, please pay ${LINK} `)
    expect(to().value).toBe(W)
    expect(amount().value).toBe('5')
    expect(amount().getAttribute('aria-label')).toBe('Amount in XLM')
    expect(text()).toContain(`It pays the wallet ${SHOP.slice(0, 8)}…${SHOP.slice(-6)}`)
    expect(row('Asked for')).toBe('5 XLM')
    expect(screen.getByText('Invoice 104').tagName).toBe('Q')
    expect(text()).not.toContain('You were asked for')
    // Stellar takes no memo here, so none is offered.
    expect(screen.queryByLabelText(/^Memo/)).toBeNull()

    await toCheck()
    expect(document.querySelector('.veil-address')!.textContent).toBe(W)
    expect(row('The wallet it pays')).toBe(`${SHOP.slice(0, 8)}…${SHOP.slice(-6)}`)
    expect(row('Their note')).toBe('Invoice 104')
    expect(screen.queryByText('Veil\'s fee')).toBeNull()
    expect(fetchPlatformFee).not.toHaveBeenCalled()

    await act(async () => { fireEvent.click(button('Confirm & sign')) })
    await heading('Sent')
    const { digest, what } = paid()
    expect(what).toEqual([50_000_000n, 'XLM', SHOP])
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(digest)
    const page = new URL((screen.getByRole('link', { name: /pay page/ }) as HTMLAnchorElement).href)
    expect(page.pathname + page.search).toBe(`/pay/${W}?n=testnet&asset=XLM&amount=5&for=Invoice+104&from=77`)
  })

  it('that is not right is refused in words, and leaves nothing behind, not even an older address', async () => {
    await openSend()
    await type(to(), FRIEND)
    await type(to(), LINK.replace('amount=5', 'amount=5e9'))
    expect(text()).toContain('The amount in this link is not right.')
    expect(to().value).toBe('')
    expect(amount().value).toBe('')
    expect(button(/^Review/).disabled).toBe(true)
    await type(to(), LINK)
    expect(text()).not.toContain('is not right')
    expect(amount().value).toBe('5')
  })

  it('that asks for no amount does not keep the amount of the link before it, and keeps one that was typed', async () => {
    await openSend()
    await type(to(), LINK)
    await type(to(), LINK.replace('&amount=5', ''))
    expect(amount().value).toBe('')
    await type(amount(), '7.5')
    await type(to(), LINK.replace('&amount=5', ''))
    expect(amount().value).toBe('7.5')
  })

  // Breaks: 5 XLM is asked for, and 5 USDC is paid.
  it('cannot be paid before the asset it asks for is chosen, and says so when the account has none of it', async () => {
    holds(xlm)
    await openSend()
    await type(to(), LINK.replace('asset=XLM', 'asset=EURC'))
    expect(amount().getAttribute('aria-label')).toBe('Amount in EURC')
    expect(text()).toContain('You have no EURC to send.')
    expect(button(/^Review/).disabled).toBe(true)
  })

  it('lets the person pay another amount or asset, and says what was asked for', async () => {
    await openSend()
    await type(to(), LINK)
    await type(amount(), '3')
    expect(text()).toContain('You were asked for 5 XLM. This pays 3 XLM.')
    fireEvent.click(button(/^Pay with/))
    await act(async () => { fireEvent.click(screen.getByRole('option', { name: /USDC/ })) })
    expect(text()).toContain('You were asked for 5 XLM. This pays 3 USDC.')
    await pay()
    await heading('Sent')
    expect(paid().what).toEqual([30_000_000n, 'USDC', SHOP])
  })
})

describe('a bare deposit address', () => {
  it('is paid what is typed, to the last digit', async () => {
    await openSend()
    await type(to(), W)
    await type(amount(), '0.0000001')
    await pay()
    await heading('Sent')
    expect(paid().what).toEqual([1n, 'USDC', SHOP])
  })

  it('is not paid when one letter of it changed', async () => {
    await openSend()
    await type(amount(), '5')
    await type(to(), W.slice(0, -1) + (W.endsWith('A') ? 'B' : 'A'))
    expect(text()).toContain('This deposit address is not right.')
    expect(button(/^Review/).disabled).toBe(true)
  })

  // Breaks: the money comes in without a name, in a token that the owner's list does not count.
  it('is not paid in an asset that would come in without a name', async () => {
    holds(aqua, xlm)
    await openSend()
    await type(to(), W)
    await type(amount(), '5')
    expect(text()).toContain('A deposit address is paid in XLM, USDC or EURC.')
    expect(button(/^Review/).disabled).toBe(true)
  })

  it('of the person’s own wallet is said to be theirs, by its name, and can be paid', async () => {
    const made = makeDepositAddress(OWN, { name: 'Kemi', fromLedger: null })
    if (!made.ok) throw new Error(made.reason)
    await openSend()
    await type(to(), made.made.address)
    expect(text()).toContain('This is a deposit address of your own, “Kemi”.')
    await type(amount(), '1')
    await toCheck()
    expect(row('The wallet it pays')).toMatch(/, your own$/)
    await act(async () => { fireEvent.click(button('Confirm & sign')) })
    await heading('Sent')
    expect(paid(made.made.address).what).toEqual([10_000_000n, 'USDC', OWN])
  })

  it('takes no memo, and a memo that was typed for another address stands in the way until it is out', async () => {
    await openSend()
    await type(field(/^Memo/), 'order 7')
    await type(to(), LINK)
    expect(screen.getByRole('alert').textContent).toMatch(/deposit address .* cannot carry a memo/)
    expect(button(/^Review/).disabled).toBe(true)
    await type(field(/^Memo/), '')
    expect(screen.queryByLabelText(/^Memo/)).toBeNull()
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
  })
})

describe('one press', () => {
  // Breaks: two payments for one press.
  it('makes one payment, however often it is pressed', async () => {
    await openSend()
    await type(to(), LINK)
    await toCheck()
    const confirm = button('Confirm & sign')
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm) })
    await heading('Sent')
    expect(passkey).toHaveBeenCalledTimes(1)
    paid()
  })

  it('signs nothing before the passkey, and nothing when it is closed', async () => {
    passkey.mockRejectedValue(Object.assign(new Error('closed'), { name: 'NotAllowedError' }))
    await openSend()
    await type(to(), LINK)
    await pay()
    await waitFor(() => expect(amount().value).toBe('5'))
    expect(net.asked).toEqual([])
    expect(to().value).toBe(W)
  })

  it('may have gone through when Stellar does not say, and is not offered again', async () => {
    Object.assign(net, { status: 'lost', looked: 'NOT_FOUND' })
    jest.useFakeTimers({ advanceTimers: true })
    try {
      await openSend(`?to=${W}&n=testnet&asset=XLM&amount=5`)
      await pay()
      await heading('Sending')
      await act(async () => { await jest.advanceTimersByTimeAsync(120_000) })
      await heading('Sent, not confirmed yet')
      expectInDoubt()
      // It is found at last: then it is sent, and the screen says so by itself.
      net.looked = 'SUCCESS'
      await act(async () => { await jest.advanceTimersByTimeAsync(5_000) })
      await heading('Sent')
    } finally {
      jest.useRealTimers()
    }
  })

  function expectInDoubt() {
    expect(new Set(net.sent.map(String)).size).toBe(1)
    // Breaks: loading the page again fills in a payment that may have been made.
    expect(new Set(addressWhenSent)).toEqual(new Set(['']))
    expect(window.location.search).toBe('')
    expect(screen.queryByRole('button', { name: /again|Confirm|Review/ })).toBeNull()
    expect(screen.getByRole('link', { name: /pay page/ })).toBeTruthy()
  }
})

describe('handed over by another page', () => {
  it('is filled in all at once, with what is still to come', async () => {
    await openSend(`?to=${W}&n=testnet&asset=XLM&amount=20&for=Shoes&rest=12`)
    expect(to().value).toBe(W)
    expect(amount().value).toBe('12')
    expect(row('Asked for')).toBe('20 XLM')
    expect(row('Still to come')).toBe('12 XLM')
    expect(text()).not.toContain('This pays')
    await pay()
    await heading('Sent')
    expect(paid().what).toEqual([120_000_000n, 'XLM', SHOP])
  })

  it('is refused whole when a part of it is wrong', async () => {
    await openSend(`?to=${W}&n=testnet&asset=AQUA&amount=5`)
    expect(screen.getByRole('alert').textContent).toMatch(/^Payment request refused\. /)
    expect([to().value, amount().value]).toEqual(['', ''])
  })
})

describe('on mainnet', () => {
  beforeEach(() => { mockOn.name = 'mainnet' })

  // Breaks: real money is sent to an address that only works with test money.
  it.each(['typed', 'handed over'])('a bare deposit address cannot be paid when it is %s', async (how) => {
    await openSend(how === 'typed' ? '' : `?to=${W}&asset=XLM&amount=5`)
    if (how === 'typed') {
      await type(amount(), '5')
      await type(to(), W)
    }
    expect(text()).toMatch(/A deposit address that starts with W works on the test network only.*Ask for a new link/)
    expect(button(/^Review/).disabled).toBe(true)
    await act(async () => { fireEvent.submit(to().closest('form')!) })
    expect(screen.queryByRole('heading', { name: 'Check it, then sign' })).toBeNull()
    expect(net.asked).toEqual([])
  })

  it.each(['pasted', 'handed over'])('a link for the test network that is %s fills in nothing, and leads there with the same payment', async (how) => {
    await openSend(how === 'pasted' ? '' : `?to=${W}&n=testnet&asset=XLM&amount=5&for=Invoice+104&from=77`)
    if (how === 'pasted') await type(to(), LINK)
    expect([to().value, amount().value]).toEqual(['', ''])
    expect(text()).toContain('This payment of 5 XLM is for the test network, and your wallet is on mainnet.')
    // Breaks: the words are above the field, off a phone's screen.
    expect(intoView).toHaveBeenCalled()
    expect(complaints.mock.calls.map(String).filter((said) => said.includes('useEffect must not return'))).toEqual([])
    fireEvent.click(button('Try it with test money'))
    const [network, page] = mockSwitch.mock.calls[0]
    expect(network).toBe('testnet')
    expect(readHandOver(new URL(page!, 'https://veil.test').searchParams)).toMatchObject({ address: W, asset: 'XLM', amount: 50_000_000n, note: 'Invoice 104', fromLedger: 77 })
  })

  it('refuses a link for mainnet itself', async () => {
    await openSend()
    await type(to(), LINK.replace('n=testnet', 'n=mainnet'))
    expect(text()).toMatch(/this link is for mainnet\. Do not pay it/)
    expect(to().value).toBe('')
  })
})

describe('a payment that was made a moment ago', () => {
  const HASH = 'ab'.repeat(32)
  const paidEarlier = () => rememberPaid({ network: 'testnet', address: W, hash: HASH, asset: 'XLM', amount: 50_000_000n, until: Math.floor(Date.now() / 1000) + 60 })

  // Breaks: it is paid a second time, because Send forgot the first.
  it('is not made again while it is in doubt, and can be once it cannot go through any more', async () => {
    paidEarlier()
    net.looked = 'NOT_FOUND'
    await openSend()
    await type(to(), LINK)
    expect(text()).toContain('You sent 5 XLM to this address a moment ago, and it is not confirmed yet.')
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(HASH)
    expect(button(/^Review/).disabled).toBe(true)
    net.closed = Date.now()
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false), { timeout: 6_000 })
    expect(depositsPaidIn(depositsPaidText())).toMatchObject([{ is: 'gone' }])
    expect(text()).not.toContain('a moment ago')
  }, 10_000)

  it('does not stand in the way of another address', async () => {
    paidEarlier()
    net.looked = 'NOT_FOUND'
    await openSend()
    await type(to(), LINK.replace(W, encodeMuxedContract(SHOP, 105n)))
    await waitFor(() => expect(button(/^Review/).disabled).toBe(false))
  })
})

describe('a link that was paid before', () => {
  const came = (amount: bigint) => { net.cameIn = [paymentEvent({ to: SHOP, from: FRIEND, id: '104', asset: 'XLM', amount, ledger: 90 })] }

  // Breaks: somebody finds the link in their chat again, and pays it a second time.
  it('says so, on the form and on the check, and can still be paid', async () => {
    came(50_000_000n)
    await openSend()
    await type(to(), LINK)
    await screen.findByText(/This was paid already: 5 XLM came in\./)
    expect(screen.getByRole('link', { name: /pay page/ }).getAttribute('href')).toContain(`/pay/${W}?`)
    await toCheck()
    expect(text()).toContain('This was paid already: 5 XLM came in.')
  })

  it('fills in the rest alone when some of it came in, and leaves an amount that was typed', async () => {
    came(20_000_000n)
    await openSend()
    await type(to(), LINK)
    await waitFor(() => expect(amount().value).toBe('3'))
    expect(row('Still to come')).toBe('3 XLM')
    expect(text()).not.toContain('This pays')
    await type(amount(), '1')
    expect(text()).toContain('You were asked for 3 XLM. This pays 1 XLM.')
    await toCheck()
    expect(text()).toContain('You were asked for 3 XLM. This pays 1 XLM.')
  })

  it('says that it could not check when the network does not answer', async () => {
    net.silent = true
    await openSend()
    await type(to(), LINK)
    await screen.findByText(/could not check just now whether this was paid already/, {}, { timeout: 4_000 })
    expect(button(/^Review/).disabled).toBe(false)
  })
})

describe('what a link leaves behind', () => {
  // Breaks: the next recipient gets an amount that somebody else asked for.
  it('is not its amount, when another recipient or a bad link takes its place', async () => {
    await openSend()
    await type(to(), LINK)
    await type(to(), FRIEND)
    expect([to().value, amount().value]).toEqual([FRIEND, ''])
    await type(to(), LINK)
    await type(to(), LINK.replace('amount=5', 'amount=5x'))
    expect([to().value, amount().value]).toEqual(['', ''])
    await type(to(), LINK)
    await type(amount(), '2')
    await type(to(), FRIEND)
    expect(amount().value).toBe('2')
  })
})

describe('the amount', () => {
  // Breaks: 1,5 is paid as 15.
  it('takes a comma for the decimals, and never leaves a sign out in silence', async () => {
    await openSend()
    await type(to(), W)
    await type(amount(), '1,5')
    expect(amount().value).toBe('1.5')
    for (const strange of ['1 000', '1,000', '1.000,5', '1e3', '5 XLM']) {
      await type(amount(), strange)
      expect(amount().value).toBe(strange)
      expect(text()).toContain('Write the amount in numbers, like 12.5')
      expect(button(/^Review/).disabled).toBe(true)
    }
    await type(to(), FRIEND)
    await type(amount(), '1 000')
    expect(button(/^Review/).disabled).toBe(true)
  })

  // Breaks: Max fails in a ledger, costs a fee, and fails again.
  it('leaves the fee’s room of XLM, and says that what is not used comes back', async () => {
    holds(xlm)
    await openSend()
    expect(text()).toMatch(/48\.\d+ XLM available/)
    await type(to(), W)
    // 50, less the reserve of 1.5 and 11 for the fee.
    expect(text()).toMatch(/37\.\d+ XLM available/)
    expect(text()).toContain('stays behind for the network\'s reserve and fee. What the fee does not use comes back.')
    await act(async () => { fireEvent.click(button('Max')) })
    await toCheck()
    expect(row('Network fee')).toBe('Usually less than 0.02 XLM')
    expect(text()).toContain('What is not used comes back at once.')
  })
})

describe('the check', () => {
  // Breaks: the loudest words before signing are not true of this payment, and are gone when they are.
  it('does not say that the wallet is linked to this website, as its spending account pays', async () => {
    await openSend()
    await type(to(), LINK)
    await toCheck()
    await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
    expect(text()).not.toContain(FIRST_SPEND_LIMITATION_MESSAGE)
    await act(async () => { fireEvent.click(button('Confirm & sign')) })
    await heading('Sent')
    expect(Object.keys(localStorage).filter((key) => key.startsWith('veil_first_spend'))).toEqual([])
    expect(screen.getByText('Invoice 104').tagName).toBe('Q')
  })
})

describe('handed over with a lock, or while an app waits', () => {
  it('can only be paid in the asset it is priced in', async () => {
    await openSend(`?to=${W}&asset=USDC&issuer=${issuerOf('USDC', 'testnet')}&amount=5&lock=asset`)
    await screen.findByText(/can only be paid in USDC\./)
    expect(screen.queryByRole('button', { name: /^Pay with/ })).toBeNull()
    await pay()
    await heading('Sent')
    expect(paid().what).toEqual([50_000_000n, 'USDC', SHOP])
  })

  it('puts the keyboard on the payment', async () => {
    await openSend(`?to=${W}&n=testnet&asset=XLM&amount=5`)
    expect(document.activeElement!.textContent).toBe('Your payment')
  })

  it('says whose payment this window is for, when the memo cannot be taken out', async () => {
    const app = CONNECT_APPS.santa
    writePending({ appId: 'santa', origin: app.origins[0], request: { type: 'pay', id: 'request-1', to: FRIEND, amount: '5', asset: 'XLM', reference: 'order7' } })
    await openSend(`?to=${FRIEND}&amount=5&memo=order7`)
    await type(to(), LINK)
    expect(text()).toContain(`${app.name} asked for another payment, and finds it by this memo.`)
    expect(text()).not.toContain('Take the memo out')
  })
})
