/**
 * Deposit addresses with real money, in a browser that is in the trial: the
 * owner's page, the pay page and Send. The real code from the screen to the bytes,
 * behind a stand-in for mainnet's RPC. In any other browser they stay as they were:
 * SendDeposit, DepositAddressesScreen and PayLinkScreen test that.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Address, Keypair, Networks, StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))
const mockSetup = { is: 'this-website' }
jest.mock('../../lib/walletDeployment', () => ({
  ...jest.requireActual('../../lib/walletDeployment'),
  getDeploymentState: async () => 'deployed',
  getWalletSetup: async () => mockSetup.is,
}))
jest.mock('qrcode.react', () => {
  const Qr = ({ value }: { value: string }) => jest.requireActual('react').createElement('i', { 'data-qr': value })
  return { QRCodeCanvas: Qr, QRCodeSVG: Qr }
})
const mockOn: { name: 'testnet' | 'mainnet' } = { name: 'mainnet' }
const mockSwitch = jest.fn((_to: string, _page?: string) => true)
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS[mockOn.name], getNetworkName: () => mockOn.name, setActiveNetwork: (to: string, page?: string) => mockSwitch(to, page) }
})
const horizon = { loadAccount: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) } }
})

import { encodeMuxedContract } from '@veil/muxed-contract'

import DepositAddressesPage from '../../app/receive/addresses/page'
import SendPage from '../../app/send/page'
import { NOT_SHOWN } from '../../hooks/useContractAddress'
import { depositAddresses, depositAssets, makeDepositAddress } from '../../lib/depositAddresses'
import { CANNOT_PAY } from '../../lib/depositPayee'
import { depositsTriedHere, readDepositsTry, stopDepositsTry } from '../../lib/depositsOpen'
import { rememberPaid, settlePaid } from '../../lib/depositsPaid'
import { issuerOf } from '../../lib/depositToPay'
import { NETWORKS } from '../../lib/network'
import { walletLocal, walletSession } from '../../lib/walletStorage'
import { rpcAnswer, type PaymentEvent } from '../../lib/__tests__/fixtures/depositEvents'
import { mainnetAnswer, mainnetAsItIs, type Mainnet } from '../../lib/__tests__/fixtures/mainnetPayment'
import { muxedIn, readSent, times } from '../../lib/__tests__/fixtures/testnetPayment'
import { PayScreen } from '../deposit/pay/PayScreen'

const spending = Keypair.random()
const OWN = StrKey.encodeContract(Buffer.alloc(32, 1))
const SHOP = StrKey.encodeContract(Buffer.alloc(32, 9))
const W = encodeMuxedContract(SHOP, 104n)
const LINK = `https://app.useveilapp.xyz/pay/${W}?n=mainnet&asset=USDC&amount=5&for=Invoice+104&from=77`
const xlm = { asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }
const usdc = { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuerOf('USDC', 'mainnet'), balance: '100.0000000' }
const holds = (...balances: object[]) =>
  horizon.loadAccount.mockImplementation(async () => ({ balances, subentry_count: balances.length - 1, num_sponsoring: 0, num_sponsored: 0 }))

let net: Mainnet
let cameIn: PaymentEvent[]
let looks: number
/** Methods that nobody answers, until they are taken out of it. */
let silent: Set<string>
/** The network’s last ledger. */
let latest: number
beforeEach(() => {
  net = mainnetAsItIs()
  cameIn = []
  looks = 0
  silent = new Set()
  latest = 100
  mockOn.name = 'mainnet'
  mockSetup.is = 'this-website'
  mockSwitch.mockClear()
  localStorage.clear()
  sessionStorage.clear()
  readDepositsTry('?try=mainnet')
  window.history.replaceState(null, '', '/')
  global.fetch = (async (url: string, { body, signal }: { body: string; signal: AbortSignal }) => {
    // Breaks: a page about real money asks the test network, or the other way round.
    expect(url).toBe(NETWORKS.mainnet.rpcUrl)
    if (body.includes('getEvents')) looks += 1
    if (silent.has(JSON.parse(body).method)) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    if (/getEvents|getLatestLedger/.test(body)) return rpcAnswer(body, cameIn, latest)
    return mainnetAnswer(net, url, body, SHOP)
  }) as unknown as typeof fetch
  walletSession.setItem('invisible_wallet_address', OWN)
  walletSession.setItem('veil_signer_secret', spending.secret())
  walletLocal.setItem('invisible_wallet_key_id', btoa('a passkey'))
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: jest.fn(async () => ({})) } })
  HTMLElement.prototype.scrollIntoView = jest.fn()
  holds(usdc, xlm)
})

const text = () => document.body.textContent!.replace(/\u00A0/g, ' ')
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)) })
const type = (label: RegExp, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }) })
const heading = (name: string) => screen.findByRole('heading', { name }, { timeout: 3_000 })
/** Nothing on the screen can be paid: no address, no QR of one, no command, no link that holds one. */
const noAddress = () => expect(document.body.innerHTML).not.toMatch(/W[A-Z2-7]{68}|W[A-Z2-7]{3}…|stellar contract/)

describe('the owner’s page', () => {
  const open = async (query = '') => {
    window.history.replaceState(null, '', `/receive/addresses${query}`)
    await act(async () => { render(<DepositAddressesPage />) })
  }

  it('begins the trial from its address, and takes that out of it', async () => {
    stopDepositsTry()
    await open('?try=mainnet')
    await heading('Make your first address')
    expect(depositsTriedHere()).toBe(true)
    expect(window.location.search).toBe('')
    // The way in is named nowhere on the page.
    expect(document.body.innerHTML).not.toContain('try=')
  })

  // Breaks: real money is called a test, or somebody begins with a large amount.
  it('says that the money is real, that this is new, and what moving it on takes', async () => {
    await open()
    await heading('Make your first address')
    expect(text()).toContain('On mainnet')
    expect(text()).toContain('Real money')
    expect(text()).toContain('New, so begin with a small amount')
    expect(text()).toContain('with your passkey and a little XLM in your spending account, usually less than 0.05 XLM.')
    expect(text()).toContain('A trial, in this browser only')
    expect(text()).toContain('Open this page at least once a week, and leave it open until it shows its last look.')
    expect(text()).not.toMatch(/test network|test money|no value|audited|guaranteed/i)
    expect(text()).not.toContain('Your spending account has less than')
  })

  it.each([['has none', () => holds({ ...xlm, balance: '1.0000000' })], ['is not on Stellar', () => horizon.loadAccount.mockRejectedValue({ response: { status: 404 } })]])(
    'says before the first address that the spending account needs XLM, when it %s', async (_, how) => {
      how()
      await open()
      expect(await screen.findByText(/Your spending account has less than 0\.2 XLM to spend\. .*you need your passkey and a little XLM there/)).toBeTruthy()
    })

  it('makes an address, whose pay link says mainnet and nothing of the trial', async () => {
    await open()
    await heading('Make your first address')
    await type(/Who or what/, 'Kemi')
    await press('Make address')
    const [made] = depositAddresses(OWN)
    expect(text()).toContain('For mainnet only. While this is a trial, the pay link opens only in a browser that is in the trial too.')
    expect(text()).not.toContain('so send the pay link')
    const link = screen.getByRole('link', { name: 'Pay page' }).getAttribute('href')!
    expect(link).toContain(`/pay/${made.address}?n=mainnet`)
    expect(link).not.toContain('try')
    // On the list of this network alone.
    mockOn.name = 'testnet'
    expect(depositAddresses(OWN)).toEqual([])
  })

  describe('without the network’s last ledger', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['performance'] }))
    afterEach(() => jest.useRealTimers())
    const later = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)))
    const make = async () => {
      await later(20)
      fireEvent.change(screen.getByLabelText(/Who or what/), { target: { value: 'Kemi' } })
      fireEvent.click(button('Make address'))
    }

    // Breaks: a slow moment as an address is made, and whoever pays it waits many minutes for a week of ledgers to be read.
    it('goes by the one it read as the form opened, when it does not come in time', async () => {
      await open()
      await later(20)
      silent.add('getLatestLedger')
      latest = 200
      await make()
      await later(4_100)
      expect(depositAddresses(OWN)).toMatchObject([{ name: 'Kemi', fromLedger: 100 }])
      expect(screen.getByRole('link', { name: 'Pay page' }).getAttribute('href')).toContain('&from=100')
    })

    it('waits for it longer when there is none yet', async () => {
      silent.add('getLatestLedger')
      await open()
      await make()
      await later(9_000)
      expect(depositAddresses(OWN)).toEqual([])
      silent.clear()
      // The first try is given up after 15 seconds, and the form's own by then as well.
      await later(7_000)
      expect(text()).toContain('Stellar did not answer just now, so the address was not made. Try again in a moment.')
      expect(depositAddresses(OWN)).toEqual([])
      fireEvent.click(button('Make address'))
      await later(20)
      expect(depositAddresses(OWN)).toMatchObject([{ name: 'Kemi', fromLedger: 100 }])
    })
  })

  it('says how a wallet gets on Stellar, what it costs and where, when it is not there', async () => {
    mockSetup.is = 'not-set-up'
    await open()
    await screen.findByText(NOT_SHOWN['not-set-up'])
    expect(text()).toContain('Adding a second passkey in Settings does it now, and usually costs less than 0.2 XLM from your spending account.')
    expect(screen.getByRole('link', { name: 'Go to Passkeys' }).getAttribute('href')).toBe('/settings/passkeys')
  })

  // Breaks: the owner makes an address on testnet, and thinks that they try real money.
  it('says on the test network that the trial is on, and leads to mainnet', async () => {
    mockOn.name = 'testnet'
    await open('?try=mainnet')
    expect(text()).toContain('The trial with real money is on, but your wallet is on the test network.')
    await press('Go to mainnet')
    expect(mockSwitch.mock.calls).toEqual([['mainnet', '/receive/addresses']])
    cleanup()
    stopDepositsTry()
    await open()
    expect(text()).not.toMatch(/trial|mainnet/i)
  })

  // Breaks: real money goes to a wallet that is not on Stellar.
  it.each(['not-set-up', 'android-app', 'another-passkey', 'other-settings', 'unknown'] as const)('shows, makes and gives away nothing when the wallet is %s', async (setup) => {
    makeDepositAddress(OWN, { name: 'Kemi', fromLedger: 90 })
    mockSetup.is = setup
    await open()
    await screen.findByText(NOT_SHOWN[setup])
    noAddress()
    expect(text()).not.toContain('Kemi')
    expect(document.querySelector('[data-qr], form, input')).toBeNull()
    expect(screen.queryAllByRole('button').map((one) => one.textContent)).toEqual(['Stop the trial'])
    expect(looks).toBe(0)
  })

  it('ends the trial at a press, and then is as everybody else has it', async () => {
    await open()
    await heading('Make your first address')
    await press('Stop the trial')
    expect(depositsTriedHere()).toBe(false)
    expect(text()).toContain('It works on the test network for now')
    expect(text()).not.toMatch(/Real money|trying this out/)
    cleanup()
    await open('?try=mainnet')
    await heading('Make your first address')
    cleanup()
    await open('?try=off')
    expect(text()).toContain('It works on the test network for now')
  })

  // Breaks: every open page asks a key that everybody shares ten times a minute.
  it('looks for payments every 15 seconds', async () => {
    makeDepositAddress(OWN, { name: 'Kemi', fromLedger: 90 })
    jest.useFakeTimers()
    try {
      await open()
      const later = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)))
      await later(10)
      expect(looks).toBe(1)
      await later(14_000)
      expect(looks).toBe(1)
      await later(1_500)
      expect(looks).toBe(2)
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('the pay page of a mainnet link', () => {
  const query = LINK.split('?')[1]
  const open = () => act(async () => { render(<PayScreen address={W} query={query} />) })

  it('asks for real money, and has no test button', async () => {
    await open()
    await heading('Waiting for the payment')
    expect(text()).toContain('on Stellar’s main network. This is real money.')
    expect(document.querySelector('[data-qr]')!.getAttribute('data-qr')).toBe(W)
    expect(document.querySelector('code')!.textContent).toContain(`--network mainnet --source-account YOUR_KEY --id ${depositAssets('mainnet')[1].contract}`)
    expect(text()).toContain('It sends real money')
    expect(text()).toContain('Veil pays at most 10 XLM, 10 USDC or 10 EURC at a time.')
    expect(screen.getByRole('link', { name: 'Pay with Veil' }).getAttribute('href')).toContain('n=mainnet')
    expect(text()).not.toMatch(/test (network|money|account)/i)
  })

  // Breaks: "Pay with Veil" stays off for minutes, or for ever, on a link that is some days old.
  it('lets it be paid after 10 seconds without knowing whether it was, and says so', async () => {
    silent.add('getEvents')
    jest.useFakeTimers()
    try {
      const later = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)))
      await open()
      await later(9_500)
      expect(screen.getByRole('heading', { name: 'Looking for the payment' })).toBeTruthy()
      expect(button('Pay with Veil').disabled).toBe(true)
      await later(600)
      expect(text()).toContain('This page does not know yet whether it was paid. For a link that is some days old, looking can take a few minutes.')
      expect(text()).toContain('Veil could not check yet whether this was paid already.')
      expect(screen.getByRole('link', { name: 'Pay with Veil' }).getAttribute('href')).toContain('/send?')
      expect(screen.getByRole('link', { name: 'Have a Veil wallet? Pay with it' })).toBeTruthy()
      // Also when nobody answers at all.
      await later(40_000)
      expect(screen.getByRole('heading', { name: 'The network does not answer' })).toBeTruthy()
      expect(screen.getByRole('link', { name: 'Pay with Veil' })).toBeTruthy()
      silent.clear()
      await later(60_000)
      expect(screen.getByRole('heading', { name: 'Waiting for the payment' })).toBeTruthy()
      expect(text()).not.toContain('could not check yet')
    } finally {
      jest.useRealTimers()
    }
  })

  it.each([['nothing', 'not-there'], ['other code', 'not-veil']] as const)('shows no address when %s is behind it', async (payee, why) => {
    net.payee = payee
    await open()
    await screen.findByText(CANNOT_PAY[why])
    noAddress()
    expect(document.querySelector('[data-qr], button, a[href*="/send"]')).toBeNull()
    expect(looks).toBe(0)
  })

  it('shows none until the network has said what is behind it, and asks again at a press', async () => {
    net.payee = 'silent'
    await open()
    await heading('Looking up the wallet that is paid')
    noAddress()
    await screen.findByText(CANNOT_PAY.unknown, {}, { timeout: 4_000 })
    noAddress()
    expect(screen.queryByRole('link', { name: 'Pay with Veil' })).toBeNull()
    net.payee = 'website'
    await press('Try again')
    await heading('Waiting for the payment')
  }, 10_000)

  it('goes when the trial ends in another tab', async () => {
    await open()
    await heading('Waiting for the payment')
    act(() => stopDepositsTry())
    expect(text()).toContain('this link is for mainnet. Do not pay it.')
    noAddress()
  })
})

describe('Send', () => {
  const open = async (query = '') => {
    window.history.replaceState(null, '', `/send${query}`)
    await act(async () => { render(<SendPage />) })
    await screen.findByText(/available/)
  }
  const review = () => button(/^Review/)

  it('pays a mainnet link with its number, on mainnet, and says what the fee can be', async () => {
    await open()
    await type(/^To$/, LINK)
    await waitFor(() => expect(review().disabled).toBe(false))
    await press(/^Review/)
    await heading('Check it, then sign')
    expect(screen.getByText('Network').nextElementSibling!.textContent).toBe('Stellar Mainnet')
    expect(screen.getByText('Network fee').nextElementSibling!.textContent!.replace(/\u00A0/g, ' ')).toBe('Usually less than 0.05 XLM, never more than 0.5 XLM')
    expect(text()).toContain('Stellar sets aside about 0.2 XLM for the fee while you pay.')
    expect(text()).not.toMatch(/test network|test money/i)
    expect(net.transactions).toEqual([])
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    await press('Confirm & sign')
    await heading('Sent')
    expect(net.transactions).toHaveLength(1)
    const { tx } = readSent(net.transactions[0], W, spending.publicKey(), Networks.PUBLIC)
    const call = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract()
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(depositAssets('mainnet')[1].contract)
    expect(call.args().map(scValToNative)).toEqual([spending.publicKey(), SHOP, 50_000_000n])
    expect(times(net.transactions[0], muxedIn(W))).toBe(2)
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toMatch(/\/public\//)
  })

  it('pays at most 10 at a time, says so before the passkey, and Max goes no further', async () => {
    await open()
    await type(/^To$/, LINK.replace('amount=5', 'amount=25'))
    expect(text()).toContain('While this is new on mainnet, Veil pays a deposit address at most 10 USDC at a time.')
    expect(review().disabled).toBe(true)
    await press('Max')
    expect((screen.getByLabelText(/^Amount in/) as HTMLInputElement).value).toBe('10')
    await waitFor(() => expect(review().disabled).toBe(false))
    expect(text()).toContain('You were asked for 25 USDC. This pays 10 USDC.')
  })

  it.each([['nothing', 'not-there'], ['other code', 'not-veil']] as const)('cannot pay when %s is behind the address', async (payee, why) => {
    net.payee = payee
    await open()
    await type(/^To$/, LINK)
    expect(await screen.findByText((said) => said.includes(CANNOT_PAY[why]))).toBeTruthy()
    expect(review().disabled).toBe(true)
    await act(async () => { fireEvent.submit(screen.getByLabelText(/^To$/).closest('form')!) })
    expect(screen.queryByRole('heading', { name: 'Check it, then sign' })).toBeNull()
    expect(net.asked).not.toContain('simulateTransaction')
  })

  it('says before the passkey that there is too little XLM for the fee', async () => {
    holds(usdc, { ...xlm, balance: '1.5400000' })
    await open()
    await type(/^To$/, LINK)
    expect(text()).toContain('This payment needs about 0.2 XLM free for its fee, and what is not used comes back. Your spending account has 0.04 XLM free.')
    await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
    expect(review().disabled).toBe(true)
  })

  it('says on the form that this is new, how much at a time, and what to keep for the fee', async () => {
    await open()
    await type(/^To$/, LINK)
    expect(text()).toContain('New with real money: Veil pays at most 10 at a time. Keep about 0.2 XLM free in your spending account for the fee.')
  })

  // Breaks: Send looks through days of ledgers for minutes, and says nothing of it while it can be paid.
  it('says after 10 seconds that it does not know yet whether the link was paid', async () => {
    silent.add('getEvents')
    await open()
    jest.useFakeTimers()
    try {
      const later = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)))
      fireEvent.change(screen.getByLabelText(/^To$/), { target: { value: LINK } })
      await later(9_000)
      expect(text()).not.toContain('Veil could not check')
      await later(1_500)
      expect(text()).toContain('Veil could not check just now whether this was paid already.')
      expect(review().disabled).toBe(false)
    } finally {
      jest.useRealTimers()
    }
  })

  // Breaks: what an open offer holds counts as money to send, and the payment is refused after the passkey.
  it('leaves out what the account’s open offers hold', async () => {
    holds({ ...usdc, selling_liabilities: '96.0000000' }, xlm)
    await open()
    await type(/^To$/, LINK)
    expect(text()).toContain('4 USDC available')
    expect(text()).toContain('96 USDC is held by your open offers.')
    expect(text()).toContain('That is more than you can send.')
    expect(review().disabled).toBe(true)
    await press('Max')
    expect((screen.getByLabelText(/^Amount in/) as HTMLInputElement).value).toBe('4')
  })

  // Breaks: a check that stood open in a second tab pays again without a word.
  it('says on the check that the address was paid in another tab meanwhile', async () => {
    await open()
    await type(/^To$/, LINK)
    await waitFor(() => expect(review().disabled).toBe(false))
    await press(/^Review/)
    await heading('Check it, then sign')
    expect(text()).not.toContain('a moment ago')
    act(() => {
      rememberPaid({ network: 'mainnet', address: W, asset: 'USDC', amount: 50_000_000n, hash: 'ab'.repeat(32), until: Date.now() / 1000 + 60 })
      settlePaid('ab'.repeat(32), 'landed')
    })
    expect(text()).toContain('You paid 5 USDC to this address a moment ago, and it went through. This is one more payment.')
  })

  /** A payment of the same browser to the same address, from another tab. */
  const elsewhere = () => rememberPaid({ network: 'mainnet', address: W, asset: 'USDC', amount: 50_000_000n, hash: 'ab'.repeat(32), until: Date.now() / 1000 + 60 })
  const toCheck = async () => {
    await open()
    await type(/^To$/, LINK)
    await waitFor(() => expect(review().disabled).toBe(false))
    await press(/^Review/)
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
  }

  // Breaks: the check says nothing of a payment that is still on its way from another tab, and offers to pay once more.
  it('says on the check that a payment from another tab is on its way, and waits for it', async () => {
    net.looked = { status: 'NOT_FOUND' }
    await toCheck()
    act(elsewhere)
    expect(text()).toContain('You sent 5 USDC to this address a moment ago, and it is not confirmed yet.')
    expect(button('Confirm & sign').disabled).toBe(true)
    act(() => settlePaid('ab'.repeat(32), 'landed'))
    expect(text()).toContain('This is one more payment.')
    expect(button('Confirm & sign').disabled).toBe(false)
    // What the check said is known, and it was approved all the same.
    net.looked = { status: 'SUCCESS' }
    await press('Confirm & sign')
    await heading('Sent')
    expect(net.transactions).toHaveLength(1)
  })

  // Breaks: both tabs are approved, the first payment lands while the second waits for the passkey, and it is paid twice.
  it('does not pay when one from another tab went through while the passkey was asked for', async () => {
    let approve = (_: object) => {}
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: () => new Promise((resolve) => { approve = resolve }) } })
    await toCheck()
    await press('Confirm & sign')
    await heading('Waiting for your passkey')
    act(() => {
      elsewhere()
      settlePaid('ab'.repeat(32), 'landed')
    })
    await act(async () => approve({}))
    await heading('The payment failed')
    expect(net.transactions).toEqual([])
    expect(text()).toContain('A payment to this address went through while you approved this one. Nothing more was paid. Look at that one before you pay again.Try again')
  })

  // Breaks: "The payment failed", and nobody says whether the money went.
  it('says that nothing was paid when the spending account is not open here', async () => {
    await open()
    await type(/^To$/, LINK)
    await waitFor(() => expect(review().disabled).toBe(false))
    await press(/^Review/)
    walletSession.removeItem('veil_signer_secret')
    walletLocal.removeItem('veil_signer_secret')
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    await press('Confirm & sign')
    await heading('The payment failed')
    expect(text()).toContain('Your spending account is not open in this browser. Nothing was paid.')
    cleanup()

    walletSession.setItem('veil_signer_secret', spending.secret())
    walletLocal.removeItem('invisible_wallet_key_id')
    await open()
    await type(/^To$/, LINK)
    await waitFor(() => expect(review().disabled).toBe(false))
    await press(/^Review/)
    await waitFor(() => expect(button('Confirm & sign').disabled).toBe(false))
    await press('Confirm & sign')
    await heading('The payment failed')
    expect(text()).toMatch(/No passkey for this wallet .* Nothing was paid\./)
  })

  it('does not take testnet’s USDC for the one that is asked for', async () => {
    holds({ ...usdc, asset_issuer: issuerOf('USDC', 'testnet') }, xlm)
    await open(`?to=${W}&n=mainnet&asset=USDC&amount=5`)
    expect(text()).toContain('You have no USDC to send.')
    expect(review().disabled).toBe(true)
  })

  // Breaks: a wallet on testnet is told that a payment in real money is a test.
  it('on the test network says that the link is for real money, and leads to mainnet with it', async () => {
    mockOn.name = 'testnet'
    await open()
    await type(/^To$/, LINK)
    expect(text()).toContain('This payment of 5 USDC is for mainnet, in real money, and your wallet is on the test network.')
    expect(screen.queryByRole('button', { name: 'Try it with test money' })).toBeNull()
    await press('Go to mainnet')
    expect(mockSwitch.mock.calls[0]).toEqual(['mainnet', expect.stringContaining(`to=${W}&n=mainnet`)])
  })
})
