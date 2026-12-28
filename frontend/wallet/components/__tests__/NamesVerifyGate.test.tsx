/**
 * #1079: the names page sends an unverified buyer through the one-time NIN
 * check before anything is signed or charged, and they come back to the name
 * they typed. `/verify` returns with `router.replace`, which mounts the page
 * afresh, so the name is parked in session storage for the trip.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockPush = jest.fn()
jest.mock('next/navigation', () => {
  const router = { push: (...a: unknown[]) => mockPush(...a), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})

jest.mock('@veil/sdk', () => ({
  ...jest.requireActual('@veil/sdk'),
  useInvisibleWallet: () => ({ deploy: jest.fn() }),
}))
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => undefined }))
jest.mock('../../lib/passkeySigner', () => ({
  buildSignAuthEntry: () => jest.fn(),
  getFeePayerKeypair: () => ({ publicKey: () => 'G_FEE_PAYER' }),
}))

const mockRegisterName = jest.fn()
jest.mock('../../lib/namesPurchase', () => ({
  ...jest.requireActual('../../lib/namesPurchase'),
  checkNameAvailability: async () => 'available',
  foreignPlatformOrigin: async () => null,
  planFunding: async () => null,
  registerName: (...a: unknown[]) => mockRegisterName(...a),
}))

const mockVerified = { current: false }
jest.mock('../../lib/ngn', () => ({
  ...jest.requireActual('../../lib/ngn'),
  isNairaVerified: () => mockVerified.current,
}))

import NamesPage from '../../app/names/page'
import { walletSession } from '../../lib/walletStorage'

const field = () => screen.getByLabelText('Search for a Veil name') as HTMLInputElement
const claim = () => screen.getByRole('button', { name: /^Claim for/ }) as HTMLButtonElement

async function typeAndClaim(name: string) {
  render(<NamesPage />)
  fireEvent.change(field(), { target: { value: name } })
  await waitFor(() => expect(claim().disabled).toBe(false), { timeout: 2000 })
  await act(async () => {
    fireEvent.click(claim())
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  window.sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'C_SMART_WALLET')
  mockRegisterName.mockResolvedValue('tx_hash')
})

afterEach(cleanup)

it('sends an unverified buyer to /verify, charges nothing, and gives the name back on return', async () => {
  mockVerified.current = false
  await typeAndClaim('ada')

  expect(mockRegisterName).not.toHaveBeenCalled()
  expect(mockPush).toHaveBeenCalledWith('/verify?returnTo=/names')

  // `/verify` hands back with `router.replace`: a fresh mount of the page.
  cleanup()
  render(<NamesPage />)
  await waitFor(() => expect(field().value).toBe('ada'))
})

it('lets a verified buyer claim without a detour', async () => {
  mockVerified.current = true
  await typeAndClaim('ada')

  expect(mockPush).not.toHaveBeenCalled()
  expect(mockRegisterName).toHaveBeenCalledTimes(1)
  expect(mockRegisterName.mock.calls[0][0]).toMatchObject({ name: 'ada', walletAddress: 'C_SMART_WALLET' })
})
