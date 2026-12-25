/**
 * Account merge (app/settings/danger) closes the spending account and clears
 * its key from this browser, so it must not go ahead while money is lent out
 * from that account, or while that could not be read. The network and the
 * pools are stand-ins.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

const mockLent = jest.fn()
const mockShares = jest.fn()
jest.mock('../../lib/defindex', () => ({ readVaultShares: (...args: unknown[]) => mockShares(...args) }))
jest.mock('../../lib/blend', () => ({ loadBlendPositions: (...args: unknown[]) => mockLent(...args) }))
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'mainnet' }
  // The page takes its network once, as it loads, so the network it is given follows `chosen`.
  const net = new Proxy({}, { get: (_target, key) => real.NETWORKS[chosen.name][key] })
  return { ...real, chosen, getNetwork: () => net, getNetworkName: () => chosen.name }
})
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({}) }))
/** What the wallet's own address holds, which a merge does not touch. */
const mockApart: { xlm: number | null; setup: string } = { xlm: 0, setup: 'this-website' }
jest.mock('../../lib/contractAssets', () => ({ readContractXlm: async () => mockApart.xlm, readContractAssetBalances: async () => [] }))
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getWalletSetup: async () => mockApart.setup }))
const mockSubmit = jest.fn()
jest.mock('@stellar/stellar-sdk', () => {
  const real = jest.requireActual('@stellar/stellar-sdk')
  class Server {
    async loadAccount(id: string) {
      return Object.assign(new real.Account(id, '1'), { balances: [{ asset_type: 'native', balance: '5.0' }] })
    }
    async checkMemoRequired() {}
    submitTransaction(tx: unknown) {
      return mockSubmit(tx)
    }
  }
  return { ...real, Horizon: { ...real.Horizon, Server } }
})

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import DangerPage from '../../app/settings/danger/page'
import { depositAddresses, makeDepositAddress } from '../../lib/depositAddresses'
import { walletLocal, walletSession } from '../../lib/walletStorage'
import { BLEND_FIXED_V2, BLEND_FIXED_V21 } from '../../lib/yield/mainnet'
import { DEFINDEX_USDC_VAULT_TESTNET } from '../../lib/yield/testnet'

const chosen = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

let secret: string
beforeEach(() => {
  jest.clearAllMocks()
  chosen.name = 'mainnet'
  mockShares.mockResolvedValue(0n)
  jest.spyOn(console, 'error').mockImplementation(() => {})
  localStorage.clear()
  sessionStorage.clear()
  secret = Keypair.random().secret()
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  walletSession.setItem('veil_signer_secret', secret)
  Object.assign(mockApart, { xlm: 0, setup: 'this-website' })
  mockLent.mockResolvedValue([])
  mockSubmit.mockResolvedValue({ hash: 'a'.repeat(64) })
})
afterEach(() => jest.restoreAllMocks())

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = (name: string) => act(async () => { fireEvent.click(button(name)) })
const preview = async () => {
  render(<DangerPage />)
  const to = Keypair.random().publicKey()
  for (const field of screen.getAllByPlaceholderText('G...')) fireEvent.change(field, { target: { value: to } })
  await press('Next step')
}
const confirm = async () => {
  await press('Next step')
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.change(screen.getByPlaceholderText('MERGE'), { target: { value: 'MERGE' } })
  await press('Merge Account')
}

it('stops when money is lent out, says so, and links to where it is taken out', async () => {
  mockLent.mockResolvedValue([{ poolId: BLEND_FIXED_V21.id }])
  await preview()
  screen.getByText(/You still have money lent out from this account\. Take it out first/)
  expect(screen.getByRole('link', { name: 'Open Yield' }).getAttribute('href')).toBe('/yield')
  expect(screen.getByRole('link', { name: 'Open Earn' }).getAttribute('href')).toBe('/earn')
  expect(button('Next step').disabled).toBe(true)
  // Both pools are asked, and one that does not answer is not taken for empty.
  expect(mockLent).toHaveBeenCalledWith(Keypair.fromSecret(secret).publicKey(), {
    strict: true,
    extraPools: expect.arrayContaining([BLEND_FIXED_V21.id, BLEND_FIXED_V2.id]),
  })
})

// Breaks: a wallet recovered from its phrase is sent to two pages that cannot do what they are said to.
it('says that a wallet recovered from its 12 words cannot take it out yet, and sends it nowhere', async () => {
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  mockLent.mockResolvedValue([{ poolId: BLEND_FIXED_V21.id }])
  await preview()
  screen.getByText(/has no passkey here, so it cannot take that money out yet\.$/)
  expect(screen.queryByText(/Take it out first/)).toBeNull()
  expect(screen.queryByRole('link', { name: 'Open Yield' })).toBeNull()
  expect(button('Next step').disabled).toBe(true)
})

it('asks testnet’s vault too, and stops for what is in it', async () => {
  chosen.name = 'testnet'
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  walletSession.setItem('veil_signer_secret', secret)
  mockShares.mockResolvedValue(1n)
  await preview()
  screen.getByText(/You still have money lent out/)
  expect(mockShares).toHaveBeenCalledWith(DEFINDEX_USDC_VAULT_TESTNET.id, Keypair.fromSecret(secret).publicKey(), expect.anything())
  expect(button('Next step').disabled).toBe(true)
})

it('stops when what is lent out could not be read', async () => {
  mockLent.mockRejectedValue(new Error('no answer'))
  await preview()
  screen.getByText(/Could not read whether you have money lent out/)
  expect(button('Next step').disabled).toBe(true)
})

it('asks again just before it merges, and keeps the key when money was lent since', async () => {
  await preview()
  mockLent.mockResolvedValue([{ poolId: BLEND_FIXED_V21.id }])
  await confirm()
  screen.getByText(/You still have money lent out/)
  expect(mockSubmit).not.toHaveBeenCalled()
  expect(walletSession.getItem('veil_signer_secret')).toBe(secret)
})

it('merges when nothing is lent out', async () => {
  // The other network's key, which may have no other copy. Storage itself is not told of `chosen` here, so it is on testnet's slots.
  localStorage.setItem('veil_signer_secret_mainnet', 'kept')
  await preview()
  await confirm()
  screen.getByText('Merge Successful')
  expect(mockSubmit).toHaveBeenCalledTimes(1)
  expect(walletSession.getItem('veil_signer_secret')).toBeNull()
  expect(walletSession.getItem('invisible_wallet_address')).toBeNull()
  expect(localStorage.getItem('veil_signer_secret_mainnet')).toBe('kept')
})

// Breaks: "All remaining funds have been sent" is said, and 25 XLM stay in an address that this browser no longer knows.
it.each([
  ['this-website', /Move it first, on Home/],
  ['android-app', /Only the Veil app on your phone can move/],
])('says what is in the wallet’s own address and stays there (%s)', async (setup, where) => {
  Object.assign(mockApart, { xlm: 25, setup })
  await preview()
  expect(screen.getByRole('note').textContent).toMatch(/^Not part of this: 25 XLM in your wallet’s own address\. That stays there\./)
  expect(screen.getByRole('note').textContent).toMatch(where)
  await confirm()
  screen.getByText('Merge Successful')
  expect(document.body.textContent).toContain('25 XLM was not part of it and is still in your wallet’s own address: CWALLET')
  expect(document.body.textContent).not.toMatch(/All remaining funds/)
})

// Breaks: the passkey is thrown away with the account it made, and opens something else too.
it('says to keep the passkey when money stays that it opens, and not to somebody who has none here', async () => {
  Object.assign(mockApart, { xlm: 25, setup: 'not-set-up' })
  await preview()
  expect(screen.getByRole('note').textContent).toMatch(/Move it first, on Home\. Your passkey opens it, so do not delete that\.$/)
  cleanup()
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  await preview()
  expect(screen.getByRole('note').textContent).toMatch(/Move it first, on Home\.$/)
})

it('says before it merges that the other network’s wallet opens with the same passkey, and leaves that one', async () => {
  chosen.name = 'testnet'
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  localStorage.setItem('invisible_wallet_user_id', 'ab')
  localStorage.setItem('invisible_wallet_key_id_mainnet', 'QUJDRA')
  localStorage.setItem('invisible_wallet_user_id_mainnet', 'cd')
  await preview()
  screen.getByText(/^Your mainnet wallet opens with the same passkey\. It stays as it is, with what is in it\. Keep the passkey/)
  await confirm()
  screen.getByText('Merge Successful')
  expect(localStorage.getItem('invisible_wallet_user_id')).toBeNull()
  expect(localStorage.getItem('invisible_wallet_key_id_mainnet')).toBe('QUJDRA')
  expect(localStorage.getItem('invisible_wallet_user_id_mainnet')).toBe('cd')
  cleanup()

  localStorage.setItem('invisible_wallet_key_id_mainnet', 'QUJDRQ')
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  walletSession.setItem('veil_signer_secret', secret)
  await preview()
  expect(screen.queryByText(/opens with the same passkey/)).toBeNull()
})

it('says nothing of it when nothing is there, and that it is not known when it could not be read', async () => {
  await preview()
  expect(screen.queryByRole('note')).toBeNull()
  cleanup()
  mockApart.xlm = null
  await preview()
  expect(screen.getByRole('note').textContent).toContain('could not read whether there is money')
})

// Breaks: the names somebody gave their deposit addresses are gone for good, without a word before it.
it('says that deposit addresses go too, and where to save them, only when there are some', async () => {
  chosen.name = 'testnet'
  const wallet = StrKey.encodeContract(Buffer.alloc(32, 9))
  walletSession.setItem('invisible_wallet_address', wallet)
  walletSession.setItem('veil_signer_secret', secret)
  const { unmount } = render(<DangerPage />)
  expect(screen.queryByText(/removes your deposit addresses/)).toBeNull()
  unmount()

  expect(makeDepositAddress(wallet, { name: 'Ada', fromLedger: null }).ok).toBe(true)
  await preview()
  screen.getByText(/This also removes your deposit addresses and their names/)
  expect(screen.getByRole('link', { name: 'Deposit addresses' }).getAttribute('href')).toBe('/receive/addresses')
  await confirm()
  screen.getByText('Merge Successful')
  expect(depositAddresses(wallet)).toEqual([])
  expect(screen.queryByText(/removes your deposit addresses/)).toBeNull()
})
