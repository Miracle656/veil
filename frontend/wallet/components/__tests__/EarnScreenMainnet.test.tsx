/** Earn on mainnet (app/earn): new money goes into Fixed v2.1 only, and what is in Fixed V2 is shown and paid out. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, within } from '@testing-library/react'

jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  const params = new URLSearchParams('')
  return { useRouter: () => router, useSearchParams: () => params }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('../../lib/passkeyAuth', () => ({ requirePasskey: async () => {} }))
jest.mock('../../lib/sorobanTx', () => ({ signAndSubmitSorobanXdr: async () => 'a'.repeat(64) }))
const mockPools = jest.fn()
const mockPositions = jest.fn()
const mockAll = jest.fn(async (_: unknown) => 'xdr')
const mockPart = jest.fn(async (_: unknown) => 'xdr')
const mockSupply = jest.fn(async (_: unknown) => 'xdr')
jest.mock('../../lib/blend', () => ({
  configuredPoolIds: () => ['a'],
  loadBlendPools: () => mockPools(),
  loadBlendPositions: () => mockPositions(),
  buildBlendSupplyXdr: (p: unknown) => mockSupply(p),
  buildBlendWithdrawAllXdr: (p: unknown) => mockAll(p),
  buildBlendWithdrawXdr: (p: unknown) => mockPart(p),
}))

import { Keypair } from '@stellar/stellar-sdk'
import EarnPage from '../../app/earn/page'
import { walletSession } from '../../lib/walletStorage'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC } from '../../lib/yield/mainnet'

const usdc = MAINNET_USDC.contract
const pool = (listed: { id: string; name: string }, supplyApy: number, status: number, takeOutOnly: boolean) => ({
  id: listed.id,
  name: listed.name,
  reserves: [{ asset: usdc, code: 'USDC', supplyApy, totalSupplied: 1e7 }],
  assets: [usdc],
  status,
  takeOutOnly,
})
const position = (poolId: string, deposited: string, payable = deposited) => ({ poolId, asset: usdc, deposited, bTokenBalance: '1', payable })

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  walletSession.setItem('veil_signer_secret', Keypair.random().secret())
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: MAINNET_USDC.issuer, balance: '50.0' }] }) })) as unknown as typeof fetch
  // The older pool paying more must not draw money into it.
  mockPools.mockResolvedValue([pool(BLEND_FIXED_V21, 0.0511, 0, false), pool(BLEND_FIXED_V2, 0.2, 3, true)])
  mockPositions.mockResolvedValue([position(BLEND_FIXED_V2.id, '400000000')])
})
const opened = async () => {
  render(<EarnPage />)
  await screen.findByRole('region', { name: 'Fixed v2.1 pool' })
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

it('offers deposits into Fixed v2.1 only, and names its rate as the best', async () => {
  await opened()
  expect(screen.getAllByRole('button', { name: /^Deposit/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Deposit USDC in the Fixed v2.1 pool'])
  expect(document.querySelector('.vw-earn-best')!.textContent).toContain('5.11%')
  await press('Deposit USDC in the Fixed v2.1 pool')
  screen.getByText(/another team’s contracts.*it can be lost/)
  screen.getByText(/taking yours back may take time/)
  fireEvent.change(screen.getByLabelText('Amount to deposit'), { target: { value: '5' } })
  await press('Deposit')
  expect(mockSupply).toHaveBeenCalledWith(expect.objectContaining({ poolId: BLEND_FIXED_V21.id, assetContract: usdc, amountInStroops: 50_000_000n }))
})

it('says Fixed V2 is an older pool to who has money there, and pays all of it out', async () => {
  await opened()
  within(screen.getByRole('region', { name: 'Your deposits' })).getByText(
    'Fixed V2 is an older pool. It pays 20.00% a year on USDC now. New deposits go into Fixed v2.1. You can take yours out here.',
  )
  await press('Withdraw')
  await press('Withdraw all')
  expect(mockAll).toHaveBeenCalledWith(expect.objectContaining({ poolId: BLEND_FIXED_V2.id, value: 400_000_000n }))
})

it('takes out what the pool has free when that is less', async () => {
  mockPositions.mockResolvedValue([position(BLEND_FIXED_V21.id, '400000000', '100000000')])
  await opened()
  expect(screen.queryByText(/is an older pool/)).toBeNull()
  await press('Withdraw')
  screen.getByText(/so 10 of this can come out now/)
  await press('Withdraw 10')
  expect(mockPart).toHaveBeenCalledWith(expect.objectContaining({ poolId: BLEND_FIXED_V21.id, amount: 100_000_000n }))
  expect(mockAll).not.toHaveBeenCalled()
})
