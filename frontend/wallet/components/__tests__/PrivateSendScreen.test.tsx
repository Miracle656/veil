/** A private payment filled in from a link (app/privacy/send), and when its query leaves the address. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { redirect: jest.fn(), useRouter: () => router }
})
jest.mock('../../lib/privacy/config', () => ({ ...jest.requireActual('../../lib/privacy/config'), isPrivacyEnabled: () => true }))
const mockClient = { privateBalance: jest.fn(), privateSend: jest.fn(), recipientLookup: jest.fn() }
const mockGetClient = jest.fn()
jest.mock('../../lib/privacy/client', () => ({
  attachPrivacyProgress: () => () => {},
  getPrivacyClient: () => mockGetClient(),
  toUserFacingPrivacyError: (error: Error) => error.message,
}))

import PrivateSendPage from '../../app/privacy/send/page'

const LINK = `?to=${Keypair.random().publicKey()}&amount=2`

beforeEach(() => {
  jest.clearAllMocks()
  window.history.replaceState(null, '', `/privacy/send${LINK}`)
  mockGetClient.mockResolvedValue(mockClient)
  mockClient.privateBalance.mockResolvedValue(50_000_000n)
  mockClient.recipientLookup.mockResolvedValue({ registered: true, registryFullySynced: true })
})

const next = async (name: RegExp) => {
  await waitFor(() => expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}
const review = async () => {
  render(<PrivateSendPage />)
  await next(/^Continue/)
  await next(/^Review/)
}

// Breaks: loading the page again fills in a payment that was made, or that may have been.
it('is out of the address before it is sent, and stays out when it is not known what became of it', async () => {
  mockClient.privateSend.mockImplementation(async () => {
    expect(window.location.search).toBe('')
    throw new Error('No answer')
  })
  await review()
  await next(/^Confirm/)
  await screen.findByText('No answer')
  // Breaks: the same payment is offered again, and made twice.
  await screen.findByRole('heading', { name: 'Veil does not know if this was sent' })
  expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull()
  expect(mockClient.privateSend).toHaveBeenCalledTimes(1)
  expect(window.location.pathname + window.location.search).toBe('/privacy/send')
})

// Breaks: a payment that was not made is lost with the next load of the page.
it('is in the address again when nothing could be sent', async () => {
  await review()
  mockGetClient.mockRejectedValue(new Error('Not ready'))
  await next(/^Confirm/)
  await screen.findByText('Not ready')
  expect(mockClient.privateSend).not.toHaveBeenCalled()
  expect(window.location.search).toBe(LINK)
})

// Breaks: a payment that was made is offered again, with an error, because the balance could not be read after it.
it('is done once it has a hash, and says when the new balance could not be read', async () => {
  const hash = 'cd'.repeat(32)
  mockClient.privateSend.mockResolvedValue(hash)
  await review()
  mockClient.privateBalance.mockRejectedValue(new Error('Pool not synced'))
  await next(/^Confirm/)
  await screen.findByRole('heading', { name: 'Private send submitted' })
  expect(screen.getByText(hash)).not.toBeNull()
  expect(screen.getByRole('status').textContent).toBe('Veil could not read your new private balance.')
  expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull()

  // The old balance is not offered as the new one.
  await next(/^Send Another/)
  fireEvent.change(screen.getByLabelText(/^Recipient/), { target: { value: Keypair.random().publicKey() } })
  await next(/^Continue/)
  expect(screen.getByText('Unavailable')).not.toBeNull()
})

it('links what the pool did send before it failed', async () => {
  mockClient.privateSend.mockRejectedValue(Object.assign(new Error('Failed part way'), { hashes: ['ef'.repeat(32)] }))
  await review()
  await next(/^Confirm/)
  expect((await screen.findByRole('link', { name: /ledger/ })).getAttribute('href')).toContain('ef'.repeat(32))
})
