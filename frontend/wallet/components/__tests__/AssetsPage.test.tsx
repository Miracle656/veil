/** Removing an asset on the assets page (app/assets), with stand-ins for Horizon and the passkey. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen } from '@testing-library/react'
import { Account, Keypair, LiquidityPoolAsset, type Asset, type Operation, type Transaction } from '@stellar/stellar-sdk'

const mockHorizon = { loadAccount: jest.fn(), submitTransaction: jest.fn(), checkMemoRequired: jest.fn() }
jest.mock('@stellar/stellar-sdk', () => {
  const real = jest.requireActual('@stellar/stellar-sdk')
  return { ...real, Horizon: { ...real.Horizon, Server: class { loadAccount = mockHorizon.loadAccount; submitTransaction = mockHorizon.submitTransaction; checkMemoRequired = mockHorizon.checkMemoRequired } } }
})
jest.mock('next/navigation', () => {
  const router = { push: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('../../lib/passkeyAuth', () => ({ requirePasskey: jest.fn(async () => {}) }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrice: jest.fn(async () => null) }))
jest.mock('../../lib/issuerToml', () => ({ ...jest.requireActual('../../lib/issuerToml'), loadRegisteredIssuerMetadata: jest.fn(async () => null) }))
jest.mock('../../lib/assets', () => ({ ...jest.requireActual('../../lib/assets'), fetchAssetDisclosure: jest.fn(async () => null) }))

import AssetsPage from '../../app/assets/page'
import { getUsdcIssuer } from '../../lib/network'
import { poolIdOf } from '../../lib/pools/list'
import { walletSession } from '../../lib/walletStorage'

const signer = Keypair.random()
const USDC = { code: 'USDC', issuer: getUsdcIssuer() }
const usdcLine = { asset_type: 'credit_alphanum4', asset_code: USDC.code, asset_issuer: USDC.issuer, balance: '0.0000000', limit: '1000.0000000' }
const poolLine = { asset_type: 'liquidity_pool_shares', liquidity_pool_id: poolIdOf({ code: 'XLM', issuer: null }, USDC), balance: '0.0000000', limit: '1000.0000000' }
const native = { asset_type: 'native', balance: '9.0000000' }

const holding = (...balances: object[]) =>
  mockHorizon.loadAccount.mockImplementation(async () => Object.assign(new Account(signer.publicKey(), '7'), { subentry_count: 3, balances: [...balances, native] }))
const remove = async (xlm: string) => {
  await act(async () => void render(<AssetsPage />))
  // It is said before, as well.
  expect(screen.getByText(`Locked reserve: ${xlm} XLM (returns to spendable balance upon removal)`)).toBeTruthy()
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: `Remove (reclaim ${xlm} XLM)` })))
}
const closed = () =>
  ((mockHorizon.submitTransaction.mock.calls[0][0] as Transaction).operations as Operation.ChangeTrust[]).map(({ line, limit }) => [line instanceof LiquidityPoolAsset ? 'the pool’s' : (line as Asset).code, Number(limit)])

beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  walletSession.setItem('veil_signer_secret', signer.secret())
  mockHorizon.submitTransaction.mockResolvedValue({ hash: 'ab'.repeat(32) })
})

it('closes the empty line of a pool that used the asset with it, and says how much XLM comes back', async () => {
  holding(usdcLine, poolLine)
  await remove('1.5')
  expect(closed()).toEqual([['the pool’s', 0], ['USDC', 0]])
  expect(screen.getByText(/^Removed trustline for USDC\. 1\.5 XLM reserve returned/)).toBeTruthy()
})

it('closes only the asset’s line when no pool uses it', async () => {
  holding(usdcLine)
  await remove('0.5')
  expect(closed()).toEqual([['USDC', 0]])
  expect(screen.getByText(/^Removed trustline for USDC\. 0\.5 XLM reserve returned/)).toBeTruthy()
})

it('names one sum for what comes back, also while there is still some of the asset', async () => {
  holding({ ...usdcLine, balance: '2.0000000' }, poolLine)
  await act(async () => void render(<AssetsPage />))
  expect(screen.getByText('Locked reserve: 1.5 XLM (returns to spendable balance upon removal)')).toBeTruthy()
  expect(screen.getByText(/^Cannot remove trustline for USDC/).textContent).not.toMatch(/0\.5 XLM/)
})
