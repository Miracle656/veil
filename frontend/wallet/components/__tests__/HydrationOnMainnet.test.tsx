/**
 * Pages the server writes before anyone can tell which network the wallet is
 * on, opened directly by a wallet on mainnet. React must take over what the
 * server wrote. When the two differ it throws the whole page away, and with it
 * the theme, sidebar and mode the boot script put on <html> (app/layout.tsx).
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { StrKey } from '@stellar/stellar-sdk'
import { act, waitFor } from '@testing-library/react'
import { hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { notFound: jest.fn(), useRouter: () => router, usePathname: () => '/', useSearchParams: () => new URLSearchParams() }
})
// The server's network is testnet, which it has no way to know better, and the browser's is mainnet.
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  return { ...real, chosen, getNetwork: () => real.NETWORKS[chosen.name], getNetworkName: () => chosen.name }
})
// Receive reads whether the wallet is set up, once it is in the browser.
jest.mock('../../lib/walletDeployment', () => ({
  ANOTHER_PASSKEY_MESSAGE: '',
  getDeploymentState: jest.fn(),
  getWalletSetup: async () => 'not-set-up',
}))
// Next's own picks its effects by whether there is a window, which jsdom has on the server's side of this test too.
jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt: string }) => jest.requireActual('react').createElement('img', { src, alt }),
}))
// Perps reads its live figures from the network, and has tests of its own.
jest.mock('../defi/PerpsShowcase', () => ({
  PerpsLiveProvider: ({ children }: { children: React.ReactNode }) => children,
  PerpsPanel: () => null,
  PerpsTryout: () => null,
  PerpsReadings: () => null,
  PerpsFees: () => null,
}))

import BillsPage from '../../app/bills/page'
import BuyWithNairaPage from '../../app/buy-ngn/page'
import CashOutPage from '../../app/cashout/page'
import DefiPage from '../../app/defi/page'
import PayPerUsePage from '../../app/pay-per-use/page'
import PerpsPage from '../../app/perps/page'
import SendPage from '../../app/send/page'
import SwapPage from '../../app/swap/page'
import DefiFeaturePage from '../../app/defi/[feature]/page'
import DepositAddressesPage from '../../app/receive/addresses/page'
import OtherChainPage from '../../app/receive/other-chain/page'
import ReceivePage from '../../app/receive/page'
import { PayScreen } from '../deposit/pay/PayScreen'
import { readDepositsTry } from '../../lib/depositsOpen'
import { encodeSpendingAddress } from '../../lib/spendingAddress'
import { walletSession } from '../../lib/walletStorage'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

const PAID = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 9))
const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const MAINNET_INFO = { relayer: 'G', network: 'mainnet', sources: [{ name: 'Base', domain: 6, fastFeeBps: 1.3 }] }
/** Screens that read the network all through what they draw, and what each says on mainnet. */
const drawnByNetwork: [string, React.ComponentType, RegExp][] = [
  ['Perps', PerpsPage, /testnet only/],
  ['Pay per use', PayPerUsePage, /testnet only/],
  ['Send', SendPage, /Stellar Mainnet|Amount/],
  ['Swap', SwapPage, /You pay/],
  ['Buy with naira', BuyWithNairaPage, /Buy with naira/],
  ['Bills', BillsPage, /Bills/],
  ['Cash out', CashOutPage, /They receive|Cash out is not available/],
]

/** What the boot script sets on <html> before React runs. */
const KEPT = { theme: 'light', sidebar: 'collapsed', walletMode: 'defi' }

// Perps draws its chart to the size of its box, which jsdom does not tell.
Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} } })

let root: Root | undefined

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  Object.assign(globalThis, { fetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => MAINNET_INFO })) })
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  jest.restoreAllMocks()
})

/** `page` as the server sends it, and then as a wallet on mainnet has it. */
async function openDirectly(page: React.ReactElement) {
  const whole = (
    <html lang="en" suppressHydrationWarning>
      <head />
      <body>{page}</body>
    </html>
  )
  chosenNetwork.name = 'testnet'
  // The server has no storage, so it knows of no trial.
  const tried = localStorage.getItem('veil_deposits_try')
  localStorage.removeItem('veil_deposits_try')
  const written = renderToString(whole)
  if (tried) localStorage.setItem('veil_deposits_try', tried)

  const received = new DOMParser().parseFromString(written, 'text/html')
  const withoutScripts = Array.from(received.querySelectorAll('noscript'), (each) => each.textContent).join(' ')
  received.querySelectorAll('noscript').forEach((each) => each.replaceChildren())
  const words = received.body.textContent ?? ''
  document.documentElement?.remove()
  document.append(document.adoptNode(received.documentElement))
  Object.assign(document.documentElement.dataset, KEPT)
  chosenNetwork.name = 'mainnet'
  const complaints: string[] = []
  jest.spyOn(console, 'error').mockImplementation((...said) => void complaints.push(said.map(String).join(' ')))
  await act(async () => {
    root = hydrateRoot(document, whole, { onRecoverableError: (error) => complaints.push(String(error)) })
  })
  return { written: words, withoutScripts, complaints }
}

const pages: [string, () => Promise<React.ReactElement>, string][] = [
  ['Bring in USDC', async () => <OtherChainPage />, 'Real USDC, 1 to 100 at a time'],
  ['Receive', async () => <ReceivePage />, 'Bring USDC from Base.'],
  ['Deposit addresses', async () => <DepositAddressesPage />, 'It works on the test network for now'],
  ['the DeFi overview', async () => <DefiPage />, 'Cross-chain takes real USDC, to Veil wallets'],
  ['Perps', async () => <PerpsPage />, 'Perps run on testnet only for now'],
  ['Cross-chain’s own page', () => DefiFeaturePage({ params: Promise.resolve({ feature: 'cross-chain' }) }), 'Which chains are open'],
]

it.each(pages)('%s: React keeps what the server wrote, and <html> keeps its settings', async (_page, make, onMainnet) => {
  const { complaints } = await openDirectly(await make())
  await waitFor(() => expect(document.body.textContent).toContain(onMainnet))
  expect(complaints).toEqual([])
  expect({ ...document.documentElement.dataset }).toEqual(KEPT)
})

// Breaks: Basic | DeFi stands on Basic after a full load, because React drew the document again (error 418).
it.each(drawnByNetwork)('%s: <html> keeps its settings whichever network the browser is on', async (_name, Page, says) => {
  const { complaints } = await openDirectly(<Page />)
  await waitFor(() => expect(document.body.textContent).toMatch(says))
  expect(complaints.filter((said) => /hydrat|server/i.test(said))).toEqual([])
  expect({ ...document.documentElement.dataset }).toEqual(KEPT)
})

it('Bring in USDC: the server names no network, no chain and no limit', async () => {
  const { written } = await openDirectly(<OtherChainPage />)
  expect(written).toMatch(/Bring in USDC/)
  expect(written).not.toMatch(/Base|Sepolia|Test|Real|mainnet|\d/i)
})

// The trial of deposit addresses on mainnet is kept in the browser, so the server can say neither yes nor no.
describe.each([['in the trial', true], ['in any other browser', false]])('Deposit addresses on mainnet, %s', (_, tried) => {
  beforeEach(() => { if (tried) readDepositsTry('?try=mainnet') })

  // Breaks: the page says "do not pay it" and then asks for the payment, or React throws the page away.
  it('a pay link: the server says neither, and the browser says one thing', async () => {
    const { written, withoutScripts, complaints } = await openDirectly(<PayScreen address={encodeSpendingAddress(PAID, 104n)} query="n=mainnet&asset=XLM&amount=5" />)
    expect(written).toContain('Opening it… Do not pay anything yet.')
    // Breaks: somebody whose browser runs no scripts reads an invitation to pay, and never the warning.
    expect(withoutScripts).toBe('Deposit addresses work on the test network for now, and this link is for mainnet. Do not pay it.')
    expect(written).not.toMatch(/Do not pay it|test network|5 XLM|M[A-Z2-7]{20}/)
    await waitFor(() => expect(document.body.textContent).toMatch(tried ? /Veil could not look up|Looking up the account|is not open on Stellar/ : /this link is for mainnet\. Do not pay it\./))
    expect(complaints).toEqual([])
    expect({ ...document.documentElement.dataset }).toEqual(KEPT)
  })

  it('the owner’s page', async () => {
    const { written, complaints } = await openDirectly(<DepositAddressesPage />)
    expect(written).not.toMatch(/mainnet|test network|trying|Real money/)
    await waitFor(() => expect(document.body.textContent).toContain(tried ? 'Real money' : 'It works on the test network for now'))
    expect(complaints).toEqual([])
  })
})
