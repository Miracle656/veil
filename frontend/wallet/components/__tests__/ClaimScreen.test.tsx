/**
 * The page of a money link (app/m), as somebody opens it who may have no
 * wallet. What the ledger says and the taking itself are stand-ins, which
 * lib/__tests__/claimMoney.test.ts covers; the link, where its key is, and
 * making the wallet are the real thing.
 */
import * as React from 'react'
import { webcrypto } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TextDecoder, TextEncoder } from 'util'
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true, writable: true })
Object.assign(globalThis, { React, TextDecoder, TextEncoder, PublicKeyCredential: class {} })
localStorage.setItem('veil_storage_schema', 'v2-per-network')
localStorage.setItem('veil_network', 'mainnet')

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

const mockRouter = { push: jest.fn(), replace: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, usePathname: () => '/m' }))
const mockRegister = jest.fn()
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({ register: mockRegister }) }))
jest.mock('../../lib/supabase', () => ({ trackWalletCreated: jest.fn() }))
const mockSwitch = jest.fn((_to: string) => true)
jest.mock('../../lib/network', () => ({ ...jest.requireActual('../../lib/network'), setActiveNetwork: (to: string) => mockSwitch(to) }))
jest.mock('../../lib/claimMoney', () => ({ ...jest.requireActual('../../lib/claimMoney'), lookUp: jest.fn(), takeMoney: jest.fn() }))
let mockInside = false
jest.mock('../../lib/iosBrowser', () => ({ ...jest.requireActual('../../lib/iosBrowser'), isInsideAnotherApp: () => mockInside }))

import { generateMetadata } from '../../app/claim/[id]/page'
import { metadata as realPage } from '../../app/m/page'
import { metadata as testPage } from '../../app/mt/page'
import NotFound from '../../app/not-found'
import { ClaimScreen } from '../claim/ClaimScreen'
import { forgetLink, openLink } from '../../lib/claimLink'
import { lookUp, takeMoney, type Found, type Looked, type Taken } from '../../lib/claimMoney'
import { clearFeePayer } from '../../lib/feePayer'
import { linkCode, linkKey, linkUrl, type LinkAccount } from '../../lib/moneyLink'
import type { VeilNetworkName } from '../../lib/network'

const from = Keypair.random()
const sender = from.publicKey()
const link = linkKey(from, 'mainnet', '1')
/** The code in the link. */
const S = linkCode(from, 'mainnet', '1')
const SEED = new Uint8Array(32).fill(7)
const mine = Keypair.fromRawEd25519Seed(Buffer.from(SEED))
const USDC = 10_000_000n
const realFetch = globalThis.fetch

const account = (id: string, xlm = '9.0000000'): LinkAccount => ({ account_id: id, sequence: '1', subentry_count: 0, balances: [{ asset_type: 'native', balance: xlm }], signers: [{ key: id, weight: 1 }] })
const linkAccount = (start: string, coin: boolean): LinkAccount => ({
  ...account(link.publicKey(), start), subentry_count: coin ? 2 : 1,
  balances: [...(coin ? [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: sender, balance: '5.0000000', limit: '100.0000000', is_authorized: true }] : []), { asset_type: 'native', balance: start }],
  signers: [{ key: sender, weight: 1 }, { key: link.publicKey(), weight: 1 }],
})
const holds = (more: Partial<Extract<Found, { is: 'open' }>> = {}, start = '3.5000000'): Found => ({ is: 'open', link: linkAccount(start, more.asset !== 'XLM'), old: null, asset: 'USDC', amount: 5n * USDC, beside: 35_000_000n, sender, ...more })
const look = lookUp as jest.Mock
const takes = takeMoney as jest.Mock
const says = (found: Found, taker: LinkAccount | null = null) => look.mockResolvedValue({ found, taker, base: 5_000_000n } satisfies Looked)

const prf = (first: Uint8Array | null) => async () => ({ getClientExtensionResults: () => ({ prf: first ? { results: { first } } : {} }) })
let passkey: () => Promise<unknown>
const walletHere = ({ open = true } = {}) => {
  localStorage.setItem('invisible_wallet_key_id_mainnet', 'QUJDRA')
  localStorage.setItem('invisible_wallet_public_key_mainnet', '04')
  localStorage.setItem('invisible_wallet_address_mainnet', 'CWALLET')
  localStorage.setItem('veil_feepayer_mode', 'prf-raw')
  localStorage.setItem('veil_signer_public_key_mainnet', mine.publicKey())
  if (!open) return
  sessionStorage.setItem('invisible_wallet_address_mainnet', 'CWALLET')
  sessionStorage.setItem('veil_signer_secret_mainnet', mine.secret())
  sessionStorage.setItem('veil_signer_public_key_mainnet', mine.publicKey())
}

const open = async (network: VeilNetworkName = 'mainnet', note = '') => {
  window.history.replaceState(null, '', linkUrl(linkCode(from, network, '1'), network, note).replace('https://app.useveilapp.xyz', ''))
  await act(async () => { render(<ClaimScreen />) })
}
const button = (name: string) => screen.getByRole('button', { name })
const press = async (name: string) => {
  await act(async () => { fireEvent.click(button(name)) })
  await waitFor(() => expect(screen.queryByText(/^(Setting up your wallet|Taking it)$/)).toBeNull())
}
const page = () => document.body.textContent!.replace(/\s+/g, ' ')
const everywhere = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, window.location.href, document.body.innerHTML])

beforeEach(() => {
  jest.clearAllMocks()
  mockInside = false
  passkey = prf(SEED)
  Object.defineProperty(navigator, 'credentials', { value: { get: () => passkey() }, configurable: true })
  Object.assign(globalThis, { fetch: async () => ({ ok: false, status: 404 }) })
  mockRegister.mockImplementation(async () => {
    localStorage.setItem('invisible_wallet_key_id_mainnet', 'QUJDRA')
    localStorage.setItem('invisible_wallet_public_key_mainnet', '04')
    localStorage.setItem('invisible_wallet_address_mainnet', 'CWALLET')
    return {}
  })
  says(holds())
  takes.mockResolvedValue({ is: 'taken', hash: 'ab'.repeat(32) } satisfies Taken)
})
afterEach(() => {
  cleanup()
  clearFeePayer()
  forgetLink()
  localStorage.clear()
  sessionStorage.clear()
  Object.assign(globalThis, { fetch: realFetch })
})

describe('somebody without a wallet', () => {
  it('sees the money, the note and what comes with it before anything is asked', async () => {
    await open('mainnet', 'For the taxi')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^5 USDC\s+for you/)
    expect(page()).toContain('They wrote: For the taxi')
    expect(page()).toContain('Real money, on Stellar. 3.5 XLM comes with it, for fees. That is yours too.')
    expect(page()).toContain('No email, no phone number. It costs you nothing.')
    expect(mockRegister).not.toHaveBeenCalled()
    // Out of the address as soon as it was read.
    expect(window.location.href).toBe('http://localhost/m')
  })

  // Breaks: the key of a used link stays in this browser, or the money goes to another account than the one that was just made.
  it('makes a wallet and takes it with one press, and nothing of the key is left', async () => {
    await open()
    await press('Make a wallet and take it')
    expect(mockRegister).toHaveBeenCalledTimes(1)
    const [{ key, network, spending, oldId }] = takes.mock.calls[0]
    expect([key.publicKey(), network, spending.publicKey(), oldId]).toEqual([link.publicKey(), 'mainnet', mine.publicKey(), null])
    expect(page()).toContain('5 USDC is in your wallet.')
    expect(page()).toContain('Your wallet is in this browser. Open app.useveilapp.xyz here to see it again.')
    expect(everywhere()).not.toContain(S)
    await press('Open wallet')
    expect(mockRouter.push).toHaveBeenCalledWith('/dashboard')
  })

  it('stays where they are when the passkey was not used', async () => {
    mockRegister.mockRejectedValue(Object.assign(new Error('no'), { name: 'NotAllowedError' }))
    await open()
    await press('Make a wallet and take it')
    expect(screen.getByRole('alert').textContent).toBe('Your passkey was not used, so nothing was taken. The money waits.')
    await press('Make a wallet and take it')
    // An app's own browser may refuse without asking, and call itself Safari.
    expect(screen.getByRole('alert').textContent).toMatch(/open the link in Safari or Chrome\.$/)
    expect(takes).not.toHaveBeenCalled()
  })

  // Breaks: an iPhone that asks a second time only after another tap leaves somebody at "nothing was taken".
  it('asks for one more press when the new passkey still has to be approved', async () => {
    passkey = async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }) }
    await open()
    await press('Make a wallet and take it')
    expect(screen.getByRole('alert').textContent).toBe('Your passkey is made. Press once more and approve it. The money waits.')
    passkey = prf(SEED)
    await press('Take it')
    expect(mockRegister).toHaveBeenCalledTimes(1)
    expect(takes.mock.calls[0][0].spending.publicKey()).toBe(mine.publicKey())
  })

  // Breaks: a second passkey and a second wallet, with the first one's money out of sight.
  it('has one wallet, however often the taking fails', async () => {
    takes.mockResolvedValueOnce({ is: 'refused' })
    await open()
    await press('Make a wallet and take it')
    expect(page()).toContain('Nothing was taken, and the money is still in the link.')
    await press('Try again')
    expect(mockRegister).toHaveBeenCalledTimes(1)
    expect(takes).toHaveBeenCalledTimes(2)
    expect(page()).toContain('It is yours')
  })

  // Breaks: real money lands on a key that is gone with the browser's data.
  it('takes no real money with a key that only this browser would have', async () => {
    passkey = prf(null)
    await open()
    await press('Make a wallet and take it')
    expect(page()).toContain('This browser cannot make a key that your passkey brings back.')
    expect(button('Copy the link')).toBeTruthy()
    expect(takes).not.toHaveBeenCalled()
    expect(localStorage.getItem('veil_signer_secret_mainnet')).toBeNull()
  })

  it('is told when there is too little XLM for an account, before the passkey', async () => {
    says(holds({ beside: 25_000_000n }, '2.5000000'))
    await open()
    expect(page()).toContain('It cannot open an account for you')
    expect(screen.queryByRole('button', { name: 'Make a wallet and take it' })).toBeNull()
    await press('I have a Veil wallet already')
    expect(mockRouter.push).toHaveBeenCalledWith('/recover')
    expect('href' in openLink()).toBe(true)
  })

  it('is on the link’s network at once, as they have chosen none', async () => {
    await open('testnet')
    expect(mockSwitch).toHaveBeenCalledWith('testnet')
  })

  it('sees what of a link of XLM stays in the account', async () => {
    says(holds({ asset: 'XLM', amount: 65_000_000n, beside: 0n }, '6.5000000'))
    await open()
    expect(page()).toContain('6.5 XLM')
    expect(page()).toContain('1 XLM of it stays in your account for as long as it is open.')
  })
})

describe('inside another app', () => {
  beforeEach(() => { mockInside = true })

  // Breaks: a wallet is made where neither its passkey nor its data stays.
  it('shows the money, makes nothing and takes nothing', async () => {
    const writeText = jest.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await open()
    expect(page()).toContain('This page is open inside another app, which cannot keep a wallet.')
    expect(screen.queryByRole('button', { name: /take it|Try it here/i })).toBeNull()
    await press('Copy the link')
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`/m#${S}$`)))
    // The app's own menu hands the address on.
    expect(window.location.hash).toContain(S)
  })

  it('shows the link itself where nothing can be copied', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    await open()
    await press('Copy the link')
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toContain(S)
  })
})

describe('somebody with a wallet here', () => {
  it('takes it into that one, without a passkey', async () => {
    walletHere()
    says(holds(), account(mine.publicKey()))
    await open()
    expect(page()).toContain('It goes to your spending account.')
    expect(page()).not.toContain('your finger')
    await press('Take it')
    expect(mockRegister).not.toHaveBeenCalled()
    expect(takes.mock.calls[0][0].spending.publicKey()).toBe(mine.publicKey())
    expect(page()).not.toContain('Your wallet is in this browser.')
  })

  it('unlocks it first, and it is taken when they are back', async () => {
    walletHere({ open: false })
    says(holds(), account(mine.publicKey()))
    await open()
    await press('Take it')
    expect(takes).not.toHaveBeenCalled()
    expect(mockRouter.push).toHaveBeenCalledWith('/lock')
    cleanup()
    walletHere()
    await act(async () => { render(<ClaimScreen />) })
    expect(takes).toHaveBeenCalledTimes(1)
    expect(page()).toContain('It is yours')
  })

  // Breaks: a wallet is moved to the other network without its owner, or a link of real money is taken for test money.
  it('is asked before Veil shows the other network', async () => {
    walletHere()
    await open('testnet')
    expect(mockSwitch).not.toHaveBeenCalled()
    expect(page()).toContain('This is test money, and your Veil shows real money now.')
    await press('Show test money')
    expect(mockSwitch).toHaveBeenCalledWith('testnet')
  })

  it('takes their own link back', async () => {
    walletHere()
    says(holds({ sender: mine.publicKey() }), account(mine.publicKey()))
    await open()
    expect(page()).toContain('This is your own link')
    await press('Take it back')
    expect(page()).toContain('5 USDC and 3.5 XLM are back.')
  })
})

describe('a link with nothing to take', () => {
  const gone = (into: string | null) => says({ is: 'gone', into, sender, money: { asset: 'USDC', amount: 5n * USDC } })

  it.each([
    ['somebody else', () => Keypair.random().publicKey(), 'the money went to somebody else.'],
    ['its sender', () => sender, 'Whoever sent it took the money back.'],
    ['nobody known', () => null, 'It was taken, taken back, or never made.'],
    ['this wallet', () => mine.publicKey(), '5 USDC came to your wallet with this link.'],
  ])('says that it went to %s, and keeps no key', async (_, into, words) => {
    walletHere()
    gone(into())
    await open()
    expect(page()).toContain(words)
    expect(everywhere()).not.toContain(S)
    // The page loaded again still knows which link it was.
    cleanup()
    await act(async () => { render(<ClaimScreen />) })
    expect(page()).toContain(words)
  })

  it('says what is wrong with the link itself', async () => {
    window.history.replaceState(null, '', `/m#${S.slice(0, 12)}`)
    await act(async () => { render(<ClaimScreen />) })
    expect(page()).toMatch(/Part of the link\s*is missing/)
    expect(page()).toContain('Copy the whole link from the message and open it again.')
    for (const [other, words] of [[linkCode(from, 'testnet', '1'), 'It mixes up real money and test money.'], [S.slice(1) + S[0], 'A part of it was changed on the way.'], ['.Tea', 'Copy the whole link from the message']]) {
      window.history.replaceState(null, '', `/m#${other}`)
      await act(async () => { fireEvent(window, new Event('hashchange')) })
      expect(page()).toContain(words)
      expect(look).not.toHaveBeenCalled()
    }
    // The whole one pasted over it changes only what stands after the #.
    window.history.replaceState(null, '', `/m#${S}`)
    await act(async () => { fireEvent(window, new Event('hashchange')) })
    expect(button('Make a wallet and take it')).toBeTruthy()
    expect(look).toHaveBeenCalledTimes(1)
  })

  it('says that Stellar did not answer, and asks again', async () => {
    look.mockRejectedValueOnce(new Error('down'))
    await open()
    expect(page()).toContain('Veil could not reach Stellar. The money is where it was.')
    await press('Try again')
    expect(button('Make a wallet and take it')).toBeTruthy()
  })

  it('shows no other coin', async () => {
    says({ is: 'other-coin' })
    await open()
    expect(page()).toContain('Veil does not know this coin')
  })
})

// Breaks: the sum, or anything else of the link, is in a chat's preview; or a test is called money.
it('tells a chat only whose money it is', async () => {
  const older = (searchParams: Record<string, string>) => generateMetadata({ searchParams: Promise.resolve(searchParams) })
  expect([realPage.title, realPage.description, realPage.openGraph?.title, realPage.referrer]).toEqual(['Money for you | Veil', 'Open it to take it. You need no wallet yet.', 'Money for you | Veil', 'no-referrer'])
  expect(realPage.robots).toEqual({ index: false, follow: false })
  expect([testPage.title, testPage.openGraph?.description]).toEqual(['Test money for you | Veil', 'It has no value. It is for trying Veil.'])
  expect(await older({ network: 'mainnet', note: 'secret' })).toEqual(realPage)
  expect(await older({ network: 'testnet', note: 'secret' })).toEqual(testPage)
})

// Breaks: a chat shows the bare address and no picture, or sends the address on without its code.
it.each([['money', realPage], ['test money', testPage]])('has a picture for %s that a chat can show', (_, { openGraph, twitter, alternates }) => {
  const [image] = openGraph!.images as { url: string; width: number; height: number }[]
  expect(image.url).toMatch(/^https:\/\/app\.useveilapp\.xyz\/og-[a-z-]+\.png$/)
  const file = readFileSync(join(__dirname, '../../public', new URL(image.url).pathname))
  expect(file.length).toBeLessThan(300_000)
  // The width and the height that a PNG says itself.
  expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([image.width, image.height])
  expect((twitter as { card: string }).card).toBe('summary_large_image')
  expect([openGraph!.url, alternates]).toEqual([undefined, undefined])
})

it('has a page for an address that does not exist, with the way Home', () => {
  render(<NotFound />)
  expect(screen.getByRole('link', { name: 'Go to Home' }).getAttribute('href')).toBe('/')
  cleanup()
  walletHere()
  render(<NotFound />)
  expect(screen.getByRole('link', { name: 'Go to Home' }).getAttribute('href')).toBe('/dashboard')
})
