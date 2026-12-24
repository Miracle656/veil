/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://elsewhere.example/receive/other-chain"}
 */

/**
 * "Bring in USDC" (app/receive/other-chain) at an address that is not the web
 * wallet's own: closed on mainnet, and as it always was on testnet.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
// The wallet's network, which a test can turn to mainnet.
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  return { ...real, chosen, getNetwork: () => real.NETWORKS[chosen.name], getNetworkName: () => chosen.name }
})
const mockSetup = { is: 'this-website' }
jest.mock('../../lib/walletDeployment', () => ({ getDeploymentState: jest.fn(), getWalletSetup: async () => mockSetup.is }))

import OtherChainPage from '../../app/receive/other-chain/page'
import { keepUnfinished } from '../../lib/unfinishedTransfers'
import { walletSession } from '../../lib/walletStorage'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen
const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'

let requests: jest.Mock
/** Let every answer already given land. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

beforeEach(() => {
  chosenNetwork.name = 'testnet'
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  requests = jest.fn(async (_url: string) => ({ ok: false, status: 404, json: async () => ({}) }))
  Object.assign(globalThis, { fetch: requests })
})

// Breaks: USDC is burned from a page whose passkeys belong to another site than the wallet.
it('shows no form on mainnet, links to the main address, and asks Veil nothing', async () => {
  chosenNetwork.name = 'mainnet'
  keepUnfinished(WALLET, { domain: 6, hash: '0x' + 'bb'.repeat(32) })
  const { container } = render(<OtherChainPage />)
  await settle()
  expect(window.location.origin).toBe('https://elsewhere.example')
  expect(screen.getByRole('heading', { name: 'Open Veil at app.useveilapp.xyz' })).not.toBeNull()
  expect(screen.getByRole('link', { name: 'Go to app.useveilapp.xyz' }).getAttribute('href')).toBe(
    'https://app.useveilapp.xyz/receive/other-chain',
  )
  expect(container.querySelectorAll('input, form, button:not([data-tour-start])')).toHaveLength(0)
  // Nor how it would go, as if it could be sent from here.
  expect(screen.queryByRole('list', { name: 'The way in' })).toBeNull()
  expect(screen.queryByText(/^Real USDC|You need no XLM/)).toBeNull()
  expect(screen.getByText(/^Your transfer from Base has not arrived yet/).textContent).toContain('Paste it there')
  expect(requests).not.toHaveBeenCalled()
})

it('is the same page as ever on testnet', async () => {
  render(<OtherChainPage />)
  await settle()
  expect(screen.getByRole('region', { name: 'Your transfer' })).not.toBeNull()
  expect(screen.getByRole('region', { name: 'Sent it, but it isn’t here?' })).not.toBeNull()
  expect(screen.queryByText(/app\.useveilapp\.xyz/)).toBeNull()
})
