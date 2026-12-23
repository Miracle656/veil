/** What another app asked for is approved once: app/connect, and the Send screen it hands a payment to. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Account, Keypair } from '@stellar/stellar-sdk'

let mockPath = '/connect'
const mockRouter = { push: jest.fn(), replace: jest.fn() }
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  usePathname: () => mockPath,
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({ deploy: jest.fn() }) }))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/contractAssets', () => ({ readContractAssetBalances: async () => [] }))
const mockPasskey = jest.fn()
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: () => mockPasskey() }))
const horizon = { loadAccount: jest.fn(), checkMemoRequired: async () => {}, submitTransaction: jest.fn() }
const soroban = {
  getAccount: jest.fn(), getLatestLedger: jest.fn(), simulateTransaction: jest.fn(), sendTransaction: jest.fn(), getTransaction: jest.fn(),
}
// The simulations here name no fee. lib/__tests__/testnetFees.test.ts tries the real one.
jest.mock('@veil/testnet-fees', () => ({
  assembleCall: (tx: unknown, sim: unknown) => jest.requireMock('@stellar/stellar-sdk').rpc.assembleTransaction(tx, sim).build(),
  signCall: (tx: { sign: (key: unknown) => void }, key: unknown) => (tx.sign(key), tx),
  tooDearMessage: () => null,
  isTestnet: () => true,
  roomFor: () => 100_000_000,
}))
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  return {
    ...actual,
    Horizon: { ...actual.Horizon, Server: jest.fn(() => horizon) },
    rpc: { ...actual.rpc, Server: jest.fn(() => soroban), assembleTransaction: (tx: unknown) => ({ build: () => tx }) },
  }
})

import ConnectPage from '../../app/connect/page'
import SendPage from '../../app/send/page'
import { ConnectResume } from '../ConnectResume'
import { getUsdcIssuer } from '../../lib/network'
import { createIdleWatcher } from '../../lib/idle-lock'
import { PasskeyCeremonyError } from '../../lib/passkeyOutcome'
import { sendPathFor, type ConnectRequest } from '../../lib/connect'
import { readPending, writePending } from '../../lib/connectWindow'
import { walletLocal, walletSession } from '../../lib/walletStorage'

jest.mock('../../lib/idle-lock', () => ({ createIdleWatcher: jest.fn(() => ({ start: jest.fn(), stop: jest.fn() })) }))

const SITE = 'http://localhost:5500'
const spending = Keypair.random()
const SHOP = Keypair.random().publicKey()
const WALLET = 'C' + 'A'.repeat(55)
const call: ConnectRequest = { type: 'invoke', id: 'request-0001', contract: 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5', method: 'join', args: [] }
const pay = { type: 'pay', id: 'request-0002', to: SHOP, amount: '5', asset: 'XLM', reference: 'order-7' } as const
const site = { postMessage: jest.fn(), closed: false }
/** What the app that asked was told, leaving out that the window is ready. */
const told = () => site.postMessage.mock.calls.map(([m]) => m).filter((m) => m.kind === 'result')

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = async (name: string | RegExp) => {
  await waitFor(() => expect(button(name).disabled).toBe(false))
  await act(async () => { fireEvent.click(button(name)) })
}
const ask = (request: ConnectRequest) => writePending({ appId: 'demo', origin: SITE, request })
/** The window, as it is when it is loaded: nothing in memory, and what this window kept. */
async function load(page: React.ReactElement, path: string) {
  cleanup()
  window.history.replaceState(null, '', path)
  mockPath = path.split('?')[0]
  await act(async () => { render(page) })
}
const loadConnect = () => load(<ConnectPage />, '/connect?app=demo')

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  walletSession.setItem('veil_signer_secret', spending.secret())
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  Object.defineProperty(window, 'opener', { configurable: true, value: site })
  window.close = jest.fn()
  mockPasskey.mockResolvedValue(undefined)
  soroban.getAccount.mockImplementation(async () => new Account(spending.publicKey(), '1'))
  soroban.getLatestLedger.mockResolvedValue({ sequence: 100 })
  soroban.simulateTransaction.mockResolvedValue({ minResourceFee: '100' })
  soroban.sendTransaction.mockResolvedValue({ status: 'PENDING', hash: 'ab'.repeat(32) })
  soroban.getTransaction.mockResolvedValue({ status: 'SUCCESS' })
  horizon.loadAccount.mockImplementation(async () => Object.assign(new Account(spending.publicKey(), '1'), {
    balances: [{ asset_type: 'native', balance: '50.0000000', selling_liabilities: '0', buying_liabilities: '0' }],
    subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
  }))
  horizon.submitTransaction.mockResolvedValue({ hash: 'ab'.repeat(32) })
})
afterEach(cleanup)

/** The hash of what was sent, as the network would list it. */
const sentHash = (send: jest.Mock) => send.mock.calls[0][0].hash().toString('hex')

/** After a load: it says it was sent, links it, offers nothing to approve, and the app is told once when it is left. */
async function isNotOfferedAgain(hash: string, id: string) {
  await screen.findByRole('heading', { name: /was sent, but it is not confirmed yet/ })
  expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toContain(hash)
  expect(screen.queryByRole('button', { name: /Approve|Continue|Cancel/ })).toBeNull()
  expect(told()).toEqual([])
  await press('Back to Demo app')
  expect(told()).toEqual([expect.objectContaining({ id, result: { ok: false, error: 'cancelled' } })])
  expect(readPending()).toBeNull()
  await loadConnect()
  expect(told()).toHaveLength(1)
}

describe('a contract call another app asked for', () => {
  // Breaks: loading the window again offers the same call, and it is made twice.
  it('cannot be approved again once the network did not answer', async () => {
    soroban.sendTransaction.mockRejectedValue(new Error('Failed to fetch'))
    ask(call)
    await loadConnect()
    await press('Approve')
    await waitFor(() => expect(soroban.sendTransaction).toHaveBeenCalledTimes(1))
    await loadConnect()
    await isNotOfferedAgain(sentHash(soroban.sendTransaction), call.id)
  })

  it('cannot be approved again when the window is loaded while it is being sent', async () => {
    soroban.sendTransaction.mockReturnValue(new Promise(() => {}))
    ask(call)
    await loadConnect()
    await press('Approve')
    await waitFor(() => expect(soroban.sendTransaction).toHaveBeenCalledTimes(1))
    await loadConnect()
    await isNotOfferedAgain(sentHash(soroban.sendTransaction), call.id)
  })

  it('says so at once, without a load', async () => {
    soroban.sendTransaction.mockRejectedValue(new Error('Failed to fetch'))
    ask(call)
    await loadConnect()
    await press('Approve')
    await isNotOfferedAgain(sentHash(soroban.sendTransaction), call.id)
  })

  it('is told to the app once when it goes through', async () => {
    ask(call)
    await loadConnect()
    await press('Approve')
    await screen.findByRole('heading', { name: /Done/ })
    expect(told()).toEqual([expect.objectContaining({ id: call.id, result: expect.objectContaining({ ok: true, type: 'invoke' }) })])
    expect(readPending()).toBeNull()
  })

  it.each([
    ['the passkey prompt was closed', () => mockPasskey.mockRejectedValue(new PasskeyCeremonyError('cancelled', 'Cancelled.'))],
    ['the network refused it', () => soroban.sendTransaction.mockResolvedValue({ status: 'ERROR', hash: 'ab'.repeat(32) })],
    ['it failed on the ledger', () => soroban.getTransaction.mockResolvedValue({ status: 'FAILED' })],
  ])('can be approved again when %s', async (_case, arrange) => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    arrange()
    ask(call)
    await loadConnect()
    await press('Approve')
    await screen.findByRole('heading', { name: 'This request did not go through.' })
    await loadConnect()
    await waitFor(() => expect(button('Approve').disabled).toBe(false))
    expect(told()).toEqual([])
  })
})

describe('a payment another app asked for', () => {
  const confirm = async () => {
    ask(pay)
    await load(<SendPage />, sendPathFor(pay, getUsdcIssuer()))
    await press(/^Review/)
    await press('Confirm & sign')
  }

  it('cannot be paid again once Stellar did not answer', async () => {
    horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
    await confirm()
    await waitFor(() => expect(horizon.submitTransaction).toHaveBeenCalledTimes(1))
    await loadConnect()
    await isNotOfferedAgain(sentHash(horizon.submitTransaction), pay.id)
  })

  it('leads back to what was sent when Send is loaded again, and after the idle lock', async () => {
    horizon.submitTransaction.mockReturnValue(new Promise(() => {}))
    await confirm()
    await waitFor(() => expect(horizon.submitTransaction).toHaveBeenCalledTimes(1))
    await load(<ConnectResume />, '/send')
    expect(mockRouter.replace).toHaveBeenLastCalledWith('/connect?app=demo')

    const { onLock } = (createIdleWatcher as jest.Mock).mock.calls.at(-1)[0]
    onLock()
    expect(walletSession.getItem('invisible_wallet_address')).toBeNull()
    await loadConnect()
    await isNotOfferedAgain(sentHash(horizon.submitTransaction), pay.id)
  })

  it('says so on Send at once, and tells the app once when the person goes back', async () => {
    horizon.submitTransaction.mockRejectedValue(new Error('Network Error'))
    await confirm()
    await screen.findByRole('heading', { name: 'Sent, not confirmed yet' })
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await press('Back to Demo app')
    expect(told()).toEqual([expect.objectContaining({ id: pay.id, result: { ok: false, error: 'cancelled' } })])
    expect(readPending()).toBeNull()
  })

  it('can be paid again when Stellar refused it', async () => {
    horizon.submitTransaction.mockRejectedValue({ response: { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } } })
    await confirm()
    await screen.findByRole('heading', { name: 'The payment failed' })
    await loadConnect()
    expect(button('Continue')).toBeTruthy()
    expect(told()).toEqual([])
  })

  // Breaks: the site is told that it was paid, and hands over what was bought.
  it('is not told as paid when a payment to a contract address never reaches the ledger', async () => {
    soroban.getTransaction.mockResolvedValue({ status: 'NOT_FOUND' })
    const toContract = { ...pay, to: call.contract }
    ask(toContract)
    await load(<SendPage />, sendPathFor(toContract, getUsdcIssuer()))
    await press(/^Review/)
    jest.useFakeTimers({ advanceTimers: true })
    try {
      await press('Confirm & sign')
      await waitFor(() => expect(soroban.getTransaction).toHaveBeenCalled())
      await act(async () => { await jest.advanceTimersByTimeAsync(110_000) })
    } finally {
      jest.useRealTimers()
    }
    await screen.findByRole('heading', { name: 'Sent, not confirmed yet' })
    expect(told()).toEqual([])
    await press('Back to Demo app')
    expect(told()).toEqual([expect.objectContaining({ id: pay.id, result: { ok: false, error: 'cancelled' } })])
  })

  // Breaks: Stellar refuses it, because a payment to a contract address carries no memo.
  it('is paid to a contract address without a memo, and the app is told that there is none', async () => {
    const toContract = { ...pay, to: call.contract }
    ask(toContract)
    await load(<SendPage />, sendPathFor(toContract, getUsdcIssuer()))
    await press(/^Review/)
    await press('Confirm & sign')
    await screen.findByRole('heading', { name: 'Sent' })
    expect(soroban.sendTransaction.mock.calls[0][0].memo.type).toBe('none')
    expect(told()).toEqual([expect.objectContaining({ result: expect.objectContaining({ ok: true, type: 'pay', reference: pay.reference, memo: null }) })])
  })

  // Breaks: Send is empty but still says who asked, and what is typed again is paid without the reference.
  it('leads back to the request when Send is loaded again during the passkey prompt', async () => {
    walletLocal.setItem('invisible_wallet_key_id', btoa('a passkey'))
    Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: () => new Promise(() => {}) } })
    await confirm()
    expect(horizon.submitTransaction).not.toHaveBeenCalled()
    await load(<ConnectResume />, window.location.pathname + window.location.search)
    expect(mockRouter.replace).toHaveBeenLastCalledWith('/connect?app=demo')
    await loadConnect()
    await press('Continue')
    expect(mockRouter.push).toHaveBeenLastCalledWith(sendPathFor(pay, getUsdcIssuer()))
  })

  it('is left on Send while what was asked for is in the address', async () => {
    ask(pay)
    await load(<ConnectResume />, sendPathFor(pay, getUsdcIssuer()))
    expect(mockRouter.replace).not.toHaveBeenCalled()
  })

  // Breaks: the link leads to the other network's explorer, where it reads as never sent.
  it('is linked on the network it was sent on, whatever network the wallet is on now', async () => {
    writePending({ appId: 'demo', origin: SITE, request: pay, sent: { hash: 'cd'.repeat(32), network: 'mainnet' } })
    await loadConnect()
    expect(screen.getByRole('link', { name: /ledger/ }).getAttribute('href')).toBe(`https://stellar.expert/explorer/public/tx/${'cd'.repeat(32)}`)
  })
})
