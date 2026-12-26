/**
 * Send and Cash out pay from the spending account. Money of the same asset in the
 * wallet's own address is offered as a move first, and only when this website can
 * make that move. When it cannot, the page says where the money is and what opens it.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }))
jest.mock('../../lib/platformFee', () => ({ fetchPlatformFee: async () => null }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrices: async () => ({}) }))
jest.mock('../../lib/offramp', () => ({
  ...jest.requireActual('../../lib/offramp'), isOfframpAvailable: async () => true, lastKnownAvailability: () => true, getOfframpRate: async () => ({ rate: 1500 }),
}))
jest.mock('../../lib/ngn', () => ({ ...jest.requireActual('../../lib/ngn'), isNairaNetwork: () => true }))
let mockSetup = 'android-app'
let mockHeld = true
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getWalletSetup: async () => mockSetup }))
jest.mock('../../lib/contractAssets', () => ({
  readContractAssetBalances: async () => (mockHeld ? [{ code: 'USDC', issuer: jest.requireActual('../../lib/network').getUsdcIssuer(), balance: '0.9998700' }] : []),
}))
const mockMove = jest.fn(async () => 'hash')
jest.mock('../../lib/moveToSpending', () => ({ moveAssetToSpending: (...args: unknown[]) => mockMove(...(args as [])) }))
jest.mock('@stellar/stellar-sdk', () => {
  const real = jest.requireActual('@stellar/stellar-sdk')
  class Server {
    async loadAccount() {
      return { balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: jest.requireActual('../../lib/network').getUsdcIssuer(), balance: '6.6000000' }, { asset_type: 'native', balance: '7.0000000' }], subentry_count: 1, num_sponsoring: 0, num_sponsored: 0 }
    }
  }
  return { ...real, Horizon: { ...real.Horizon, Server } }
})

import CashOutPage from '../../app/cashout/page'
import SendPage from '../../app/send/page'
import { walletSession } from '../../lib/walletStorage'

const text = () => document.body.textContent!.replace(/ /g, ' ')
const move = () => screen.queryByRole('button', { name: /^Move/ })

beforeEach(() => {
  mockSetup = 'android-app'
  mockHeld = true
  mockMove.mockClear()
  window.history.replaceState(null, '', '/send')
  walletSession.setItem('invisible_wallet_address', StrKey.encodeContract(Buffer.alloc(32, 5)))
  walletSession.setItem('veil_signer_secret', Keypair.random().secret())
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ balances: [] }) })) as never
})
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear() })

/** Each page, brought to where it needs the money that is in the wallet's own address. */
const PAGES = {
  Send: async () => {
    await act(async () => { render(<SendPage />) })
    await screen.findByText(/USDC available/)
    await act(async () => { fireEvent.change(screen.getByLabelText(/^Amount in/), { target: { value: '7' } }) })
  },
  'Cash out': async () => {
    await act(async () => { render(<CashOutPage />) })
    await screen.findByLabelText('Amount in naira')
  },
}

describe.each(Object.keys(PAGES) as (keyof typeof PAGES)[])('%s', (page) => {
  // Breaks: a button that can only fail, for everybody whose wallet was made in the Veil app.
  it.each([
    ['android-app', 'and only the Veil app on your phone can move it.'],
    ['another-passkey', 'and only the device that has its passkey can move it.'],
    ['other-settings', 'and it cannot be moved on this website.'],
  ])('says where the money is, and has no button to move it (%s)', async (setup, words) => {
    mockSetup = setup
    await PAGES[page]()
    await waitFor(() => expect(text()).toContain(`0.99987 USDC is in your wallet’s own address, ${words}`))
    expect(move()).toBeNull()
    expect(text()).not.toMatch(/You will be asked for your passkey/)
  })

  it('offers the move to a wallet of this website', async () => {
    mockSetup = 'this-website'
    await PAGES[page]()
    await waitFor(() => expect(move()?.textContent).toBe('Move 0.99987 USDC'))
    await act(async () => { fireEvent.click(move()!) })
    expect(mockMove).toHaveBeenCalledTimes(1)
  })

  it.each(['unknown', 'not-set-up'])('has no button either while the wallet is %s', async (setup) => {
    mockSetup = setup
    await PAGES[page]()
    await waitFor(() => expect(text()).toContain('0.99987 USDC is in your wallet’s own address'))
    expect(move()).toBeNull()
    // Home sets the wallet up as it moves the money. This page cannot.
    expect(screen.queryByRole('link', { name: 'Home' }) !== null).toBe(setup === 'not-set-up')
  })

  it('says nothing of it when there is none', async () => {
    mockHeld = false
    await PAGES[page]()
    expect(text()).not.toContain('own address')
  })
})
