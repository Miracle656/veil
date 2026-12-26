/** The way on from "Wallet created" (components/CreateWallet.tsx), on testnet, where the screen also goes on by itself. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })
// The network is read once, as the page loads.
localStorage.setItem('veil_storage_schema', 'v2-per-network')
localStorage.setItem('veil_network', 'testnet')

import { act, fireEvent, render, screen } from '@testing-library/react'

const mockPush = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn() }) }))
jest.mock('@veil/sdk', () => ({ ...jest.requireActual('@veil/sdk'), useInvisibleWallet: () => ({ register: jest.fn() }) }))
jest.mock('../../lib/makeWallet', () => ({
  ...jest.requireActual('../../lib/makeWallet'),
  makeWallet: async () => ({ address: 'CTEST', spending: { publicKey: () => 'GTEST' } }),
}))
jest.mock('../../lib/testMoney', () => ({ fillTestAccount: async () => undefined }))

import { CreateWallet } from '../CreateWallet'
import { UNLOCK_RETURN_KEY } from '../../lib/unlockReturn'

beforeEach(() => {
  jest.useFakeTimers()
  mockPush.mockClear()
  sessionStorage.setItem(UNLOCK_RETURN_KEY, '/perps')
  Object.assign(globalThis, { fetch: async () => ({ ok: false, status: 404 }) })
})
afterEach(() => jest.useRealTimers())

async function made() {
  render(<CreateWallet title="Title" lead="Lead" />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create wallet' })); await jest.advanceTimersByTimeAsync(0) })
  return screen.getByRole('button', { name: 'Open wallet' })
}

// Breaks: the button opens the page that was asked for, and a moment later the screen opens Home over it.
it('goes on once when the button is pressed before the screen goes on by itself', async () => {
  fireEvent.click(await made())
  await act(async () => { await jest.advanceTimersByTimeAsync(5000) })
  expect(mockPush.mock.calls).toEqual([['/perps']])
})

it('goes on by itself when nothing is pressed', async () => {
  await made()
  await act(async () => { await jest.advanceTimersByTimeAsync(5000) })
  expect(mockPush.mock.calls).toEqual([['/perps']])
})
