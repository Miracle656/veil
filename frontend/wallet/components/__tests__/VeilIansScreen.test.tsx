/** Buying a Veil-ian: the account that the Veil name is on pays for it and keeps it. Nothing here reaches a network. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { Keypair, StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

const mockPayer = Keypair.random()
/** Where the wallet's passkey belongs, when that is not this website. */
let mockOrigin: string | null
const mockLedger = jest.fn()
const mockTopUp = jest.fn()
const mockAsWallet = jest.fn()
const mockAsSpending = jest.fn()
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({ deploy: jest.fn() }) }))
jest.mock('../../lib/namesPurchase', () => ({
  ...jest.requireActual('../../lib/namesPurchase'),
  foreignPlatformOrigin: async () => mockOrigin,
  topUpWalletUsdc: async (...args: unknown[]) => mockTopUp(...args),
}))
jest.mock('../../lib/sorobanRead', () => ({ ...jest.requireActual('../../lib/sorobanRead'), simulateRead: async (...args: unknown[]) => mockLedger(...args) }))
jest.mock('../../lib/walletInvoke', () => ({
  ...jest.requireActual('../../lib/walletInvoke'),
  invokeAsWallet: async (...args: unknown[]) => mockAsWallet(...args),
  invokeAsFeePayer: async (...args: unknown[]) => mockAsSpending(...args),
}))
jest.mock('../../lib/passkeySigner', () => ({ ...jest.requireActual('../../lib/passkeySigner'), getFeePayerKeypair: () => mockPayer, buildSignAuthEntry: () => jest.fn() }))

import VeilIansPage from '../../app/veil-ians/page'
import { walletSession } from '../../lib/walletStorage'

const [registry, collection, wallet] = [8, 9, 5].map((n) => StrKey.encodeContract(Buffer.alloc(32, n)))
const spending = mockPayer.publicKey()
const APP = 'android:apk-key-hash:x'
type Each = { wallet: number | null; spending: number | null }
/** Veil names and USDC on each account. Null: no answer. */
let names: Each
let usdc: Each
const of = (each: Each, address: unknown) => (address === wallet ? each.wallet : address === spending ? each.spending : 0)

beforeEach(() => {
  process.env.NEXT_PUBLIC_NAMES_CONTRACT_ID = registry
  process.env.NEXT_PUBLIC_MASQUERADE_CONTRACT_ID = collection
  localStorage.setItem('veil_network', 'mainnet')
  walletSession.setItem('invisible_wallet_address', wallet)
  ;[mockOrigin, names, usdc] = [null, { wallet: 0, spending: 0 }, { wallet: 0, spending: 20 }]
  for (const send of [mockTopUp, mockAsWallet, mockAsSpending]) send.mockReset().mockResolvedValue('ab')
  mockLedger.mockReset().mockImplementation((_rpc: unknown, contract: string, method: string, args: xdr.ScVal[]) => {
    if (method === 'sold') return []
    if (method === 'price') return 50_000_000n
    if (method !== 'balance') return null
    const has = of(contract === registry ? names : usdc, scValToNative(args[0]))
    return has === null ? null : BigInt(contract === registry ? has : has * 1e7)
  })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })
const said = () => document.body.textContent!
const button = () => screen.getByRole('button', { name: 'Or buy with the keyboard' }) as HTMLButtonElement
const FOR_HOLDERS = 'Veil-ians are for name holders.'

/** Opens the page, and one figure on it. */
async function look() {
  render(<VeilIansPage />)
  await settle()
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'View Veil-ian #11' }))
}
async function buy() {
  await look()
  fireEvent.click(button())
  fireEvent.click(screen.getByRole('button', { name: 'Press again to confirm' }))
  await settle()
}
const called = (send: jest.Mock) => send.mock.calls.map(([{ method, args }]) => [method, ...args.map(scValToNative)])

it.each([
  ['a wallet that was never used', null, { wallet: 0, spending: 1 }],
  ['a wallet that the app set up', APP, { wallet: 0, spending: 1 }],
  ['a wallet that the app set up, with a name of its own', APP, { wallet: 1, spending: 1 }],
])('the spending account buys when the name is on it, beside %s', async (_, origin, on) => {
  ;[mockOrigin, names] = [origin, on]
  await buy()
  expect(said()).not.toContain(FOR_HOLDERS)
  expect(called(mockAsSpending)).toEqual([['buy', spending, 11]])
  for (const never of [mockAsWallet, mockTopUp]) expect(never).not.toHaveBeenCalled()
  expect(said()).toContain('It is now in your spending account, beside your Veil name.')
})

it('says where the piece is, also when nobody answers after the purchase', async () => {
  names = { wallet: 0, spending: 1 }
  mockAsSpending.mockImplementation(() => {
    ;[names, usdc] = [{ wallet: null, spending: null }, { wallet: null, spending: null }]
    return 'ab'
  })
  await buy()
  expect(said()).toContain('It is now in your spending account, beside your Veil name.')
})

it.each([[{ wallet: 1, spending: 0 }], [{ wallet: 1, spending: 1 }]])('the wallet buys when the name is on it, and money moves into it first: %j', async (on) => {
  ;[names, usdc] = [on, { wallet: 1, spending: 20 }]
  await buy()
  expect(mockTopUp).toHaveBeenCalledWith(expect.objectContaining({ walletAddress: wallet, amountStroops: 40_000_000n }))
  expect(called(mockAsWallet)).toEqual([['buy', wallet, 11]])
  expect(mockAsSpending).not.toHaveBeenCalled()
  expect(said()).toContain('It is now in your Veil wallet, next to your money.')
})

it('says who pays before anything is pressed', async () => {
  names = { wallet: 0, spending: 1 }
  await look()
  expect(said()).toContain('Your Veil name is on your spending account. So that account pays the 5 USDC and keeps the piece.')
})

it('sends to the app who has the name on a wallet that only the app can use', async () => {
  ;[mockOrigin, names, usdc] = [APP, { wallet: 1, spending: 0 }, { wallet: 1, spending: 20 }]
  await look()
  expect(said()).toContain('This wallet was set up by the Veil app on your phone, so this website cannot buy with it. Your Veil name is on this wallet, so buy the piece in the app.')
  expect(said()).not.toMatch(/are for name holders|spending account buys|will move into your wallet/)
  expect(button().disabled).toBe(true)
})

it.each([
  [{ wallet: 0, spending: 0 }, FOR_HOLDERS],
  [{ wallet: 0, spending: null }, 'Could not check whether you hold a Veil name'],
  [{ wallet: null, spending: 0 }, 'Could not check whether you hold a Veil name'],
])('sends for a name only who surely has none: %j', async (on, words) => {
  names = on
  await look()
  expect(said()).toContain(words)
  expect(said().includes(FOR_HOLDERS)).toBe(words === FOR_HOLDERS)
  expect(button().disabled).toBe(true)
})

it.each([[null], [APP]])('counts only the money of the account that buys (%s)', async (origin) => {
  ;[mockOrigin, names, usdc] = [origin, { wallet: 0, spending: 1 }, { wallet: 20, spending: 3 }]
  await look()
  expect(said()).toContain('There is not enough USDC in your spending account.')
  expect(button().disabled).toBe(true)
})
