/** The spending account page (app/settings/fee-payer), where Home's notice about a key that is only in this browser leads. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))

import { Keypair } from '@stellar/stellar-sdk'
import FeePayerSettingsPage from '../../app/settings/fee-payer/page'

afterEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

// Breaks: Home says the key is only in this browser, and the page behind its button says the passkey makes it again.
it('says a random key is random, whatever mode was pinned for both networks', async () => {
  const key = Keypair.random()
  localStorage.setItem('invisible_wallet_key_id', 'QUJDRA')
  localStorage.setItem('veil_feepayer_mode', 'prf-raw')
  localStorage.setItem('veil_signer_secret', key.secret())
  const { container } = render(<FeePayerSettingsPage />)
  await screen.findAllByText(key.publicKey())
  expect(container.textContent).toContain('Stored only on this device')
  expect(container.textContent).not.toMatch(/PRF \(raw\)|reproduces on a PRF-capable device/)
  // Breaks: it offers a button that answers that the passkey makes this key already.
  expect(screen.queryByRole('button', { name: /^Try your passkey again/ })).toBeNull()
})

it('offers the passkey for a random key that was the one pinned', async () => {
  const key = Keypair.random()
  localStorage.setItem('invisible_wallet_key_id', 'QUJDRA')
  localStorage.setItem('veil_feepayer_mode', 'random')
  localStorage.setItem('veil_signer_secret', key.secret())
  render(<FeePayerSettingsPage />)
  await screen.findAllByText(key.publicKey())
  screen.getByRole('button', { name: /^Try your passkey again/ })
})

// Breaks: after the 12 words, with a random key that stayed, it offers a passkey this browser does not have.
it('does not offer the passkey to a wallet recovered from its 12 words', async () => {
  const key = Keypair.random()
  localStorage.setItem('invisible_wallet_key_id', 'recovery')
  localStorage.setItem('veil_feepayer_mode', 'random')
  localStorage.setItem('veil_signer_secret', key.secret())
  localStorage.setItem('veil_signer_secret_mode', `random ${key.publicKey()}`)
  const { container } = render(<FeePayerSettingsPage />)
  await screen.findAllByText(key.publicKey())
  expect(container.textContent).toContain('Stored only on this device')
  expect(container.textContent).not.toContain('Move this onto your passkey')
  expect(screen.queryByRole('button', { name: /^Try your passkey again/ })).toBeNull()
})
