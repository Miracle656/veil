/** Pay per use: the price, the address and the balance on the screen belong together. PaidOnce.test.tsx has what comes after a payment. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: async () => {} }))
jest.mock('../../hooks/useTestMoney', () => ({ useTestMoney: () => ({ empty: false }) }))
const mockSpendingUnits = jest.fn()
const mockCheckPrice = jest.fn()
const mockPayAndFetch = jest.fn()
jest.mock('../../lib/payPerUse', () => ({
  ...jest.requireActual('../../lib/payPerUse'),
  spendingUnits: (of: string) => mockSpendingUnits(of),
  checkPrice: (...asked: unknown[]) => mockCheckPrice(...asked),
  payAndFetch: () => mockPayAndFetch(),
}))

import PayPerUsePage from '../../app/pay-per-use/page'
import { walletSession } from '../../lib/walletStorage'
import { X402Refused } from '../../lib/x402'

const priced = { kind: 'priced', offer: { amount: '100000', payTo: 'G-SHOP', asset: 'C-USDC', maxTimeoutSeconds: 60 }, description: null }
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = async (what: HTMLElement) => { await act(async () => { fireEvent.click(what) }) }
/** A question that is answered when the test says so. */
function later<T>() {
  let answer: (value: T) => void = () => {}
  const asked = new Promise<T>((resolve) => { answer = resolve })
  return { asked, answer: (value: T) => act(async () => { answer(value) }) }
}
const open = () => act(async () => { render(<PayPerUsePage />) })

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'C' + 'A'.repeat(55))
  walletSession.setItem('veil_signer_secret', Keypair.random().secret())
  mockSpendingUnits.mockResolvedValue(1_000_000n)
  mockCheckPrice.mockResolvedValue(priced)
})
afterEach(cleanup)

// Breaks: the euros of the choice before stand under dollars.
it('shows the balance of the currency chosen last, whichever answer comes first', async () => {
  await open()
  const euros = later<bigint | null>()
  mockSpendingUnits.mockImplementation((of: string) => (of === 'EURC' ? euros.asked : Promise.resolve(1_000_000n)))
  await press(screen.getByRole('radio', { name: /EURC/ }))
  await press(screen.getByRole('radio', { name: /USDC/ }))
  expect(screen.getByText('0.1 USDC to spend')).toBeTruthy()
  await euros.answer(null)
  expect(screen.getByText('0.1 USDC to spend')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /hold EURC/ })).toBeNull()
})

// Breaks: the price of one address stands beside another, and that other one is paid.
it('keeps the address it asked until the price is there', async () => {
  const answer = later<typeof priced>()
  mockCheckPrice.mockReturnValue(answer.asked)
  await open()
  const address = screen.getByLabelText('Web address') as HTMLInputElement
  await press(button('Check the price'))
  expect(address.readOnly).toBe(true)
  await answer.answer(priced)
  expect(mockCheckPrice.mock.calls).toEqual([[address.value, '0.01', 'USDC']])
  expect(button('Pay 0.01 USDC and get it').disabled).toBe(false)
})

// Breaks: it says that money is missing, and nothing on the screen gets it.
it('offers test money when the payment finds too little of it', async () => {
  mockSpendingUnits.mockRejectedValue(new Error('Failed to fetch'))
  mockPayAndFetch.mockRejectedValue(new X402Refused('Your spending account needs 0.01 test USDC. Get some first.', 'no_funds'))
  await open()
  expect(screen.getByText('Balance not read')).toBeTruthy()
  await press(button('Check the price'))
  mockSpendingUnits.mockResolvedValue(0n)
  await press(button('Pay 0.01 USDC and get it'))
  expect(screen.getByRole('alert').textContent).toBe('Your spending account needs 0.01 test USDC. Get some first.')
  expect(button('Get 0.05 test USDC').disabled).toBe(false)
  expect(button('Pay 0.01 USDC and get it').disabled).toBe(true)
})
