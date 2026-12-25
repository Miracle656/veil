/**
 * Receive (app/receive): the address first, what the QR and Copy hold, and when
 * it offers to bring USDC in from another chain.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
// The wallet's network, which a test can turn to mainnet.
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  return { ...real, chosen, getNetwork: () => real.NETWORKS[chosen.name], getNetworkName: () => chosen.name }
})
// One XLM is 0.20 dollars, and the QR is there as the text it holds.
const mockSetup = { is: 'this-website' }
jest.mock('../../lib/walletDeployment', () => ({ ...jest.requireActual('../../lib/walletDeployment'), getWalletSetup: async () => mockSetup.is }))
jest.mock('../../lib/fetchPrice', () => ({ fetchPrice: jest.fn(async () => 0.2) }))
jest.mock('qrcode.react', () => ({
  QRCodeCanvas: ({ value }: { value: string }) => jest.requireActual('react').createElement('i', { 'data-qr': value }),
}))

import ReceivePage from '../../app/receive/page'
import { MAINNET_SOURCE_CHAINS } from '../../lib/cctpChains'
import { getAssetIssuer } from '../../lib/assets'
import { fetchPrice } from '../../lib/fetchPrice'
import { spendingKeyKindSlot, walletLocal, walletSession } from '../../lib/walletStorage'

/** Stands in for the line in lib/yield/openToAll.ts. Closed to the public, unless a test opens it. */
const mockLine = { open: false }
jest.mock('../../lib/yield/openToAll', () => ({
  get MAINNET_OPEN_TO_ALL() {
    return mockLine.open
  },
}))

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const MAINNET_INFO = { relayer: 'G', network: 'mainnet', sources: [{ name: 'Base', domain: 6, fastFeeBps: 1.3 }] }

const reply = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body })
const CLOSED = reply(
  { error: 'Veil is not delivering cross-chain USDC to Stellar mainnet on this server.', network: 'mainnet', code: 'closed' },
  503,
)
const NO_ANSWER = 'Veil could not reach its server to ask whether USDC can come in from another chain. It will ask again.'
/** Veil's server, answering every request with `answer`. */
const veil = (answer: ReturnType<typeof reply>) => {
  const requests = jest.fn(async (_url: string, _init?: RequestInit) => answer)
  Object.assign(globalThis, { fetch: requests })
  return requests
}
const link = () => screen.queryByRole('link', { name: /^From another chain/ })
/** Let every answer already given land. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

beforeEach(() => {
  chosenNetwork.name = 'testnet'
  mockLine.open = false
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
})

it.each([
  [true, 'Lend idle USDC through a Blend pool'],
  [false, 'New deposits are closed for now. If you have lent USDC, you can take it out there.'],
])('says of Earn on mainnet what is true of deposits there: open %s', async (open, words) => {
  chosenNetwork.name = 'mainnet'
  mockLine.open = open
  veil(CLOSED)
  render(<ReceivePage />)
  await settle()
  expect(screen.getByRole('link', { name: /^Earn/ }).textContent).toContain(words)
})

it('offers Base Sepolia on testnet, without asking Veil', async () => {
  const requests = veil(reply({}, 404))
  render(<ReceivePage />)
  expect(link()?.getAttribute('href')).toBe('/receive/other-chain')
  expect(link()?.textContent).toContain('Bring USDC from Base Sepolia.')
  await settle()
  expect(requests.mock.calls.map(([url]) => url).filter((url) => url.includes('/api/cctp'))).toEqual([])
})

it('leads to deposit addresses on testnet, and not on mainnet, where they are closed', async () => {
  const row = () => screen.queryByRole('link', { name: /^Deposit addresses/ })
  veil(reply({}, 404))
  const { unmount } = render(<ReceivePage />)
  expect(row()?.getAttribute('href')).toBe('/receive/addresses')
  await settle()
  unmount()
  chosenNetwork.name = 'mainnet'
  render(<ReceivePage />)
  await settle()
  expect(row()).toBeNull()
})

describe('on mainnet', () => {
  beforeEach(() => {
    chosenNetwork.name = 'mainnet'
  })

  it("offers Base once Veil's server says it delivers there", async () => {
    const requests = veil(reply(MAINNET_INFO))
    render(<ReceivePage />)
    expect(link()).toBeNull()
    await waitFor(() => expect(link()).not.toBeNull())
    expect(link()?.getAttribute('href')).toBe('/receive/other-chain')
    expect(link()?.textContent).toContain('Bring USDC from Base.')
    expect(requests).toHaveBeenCalledWith('/api/cctp/deliver?network=mainnet', { cache: 'no-store' })
  })

  it.each([
    ['is closed there', CLOSED],
    ['answers for testnet only', reply({ ...MAINNET_INFO, network: 'testnet' })],
  ])("offers nothing while Veil's server %s", async (_case, answer) => {
    const requests = veil(answer)
    render(<ReceivePage />)
    await settle()
    expect(requests).toHaveBeenCalledWith('/api/cctp/deliver?network=mainnet', { cache: 'no-store' })
    expect(link()).toBeNull()
    expect(screen.queryByText(NO_ANSWER)).toBeNull()
  })

  it.each([
    [['Base', 'Arbitrum'], 'Bring USDC from Base or Arbitrum.'],
    [['Base', 'Arbitrum', 'Linea'], 'Bring USDC from Base or 2 other chains.'],
    [['Arbitrum'], 'Bring USDC from Arbitrum.'],
  ] as [string[], string][])('names the chains Veil has open: %j', async (names, words) => {
    const open = MAINNET_SOURCE_CHAINS.filter((c) => names.includes(c.name))
    veil(reply({ ...MAINNET_INFO, sources: open.map(({ name, domain }) => ({ name, domain, fastFeeBps: null })) }))
    render(<ReceivePage />)
    await waitFor(() => expect(link()?.textContent).toContain(words))
  })

  it('says so when Veil cannot be reached, and offers it once Veil answers', async () => {
    let answer: () => ReturnType<typeof reply> = () => {
      throw new TypeError('Failed to fetch')
    }
    Object.assign(globalThis, { fetch: async () => answer() })
    jest.useFakeTimers()
    try {
      render(<ReceivePage />)
      await screen.findByText(NO_ANSWER)
      expect(link()).toBeNull()
      answer = () => reply(MAINNET_INFO)
      await act(async () => {
        jest.advanceTimersByTime(5_000)
      })
      await waitFor(() => expect(link()?.textContent).toContain('Bring USDC from Base.'))
      expect(screen.queryByText(NO_ANSWER)).toBeNull()
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('the address and what is asked for', () => {
  /** A request for test money says so. One for mainnet names no network, which means mainnet. */
  const ON_TESTNET = '&network_passphrase=Test%20SDF%20Network%20%3B%20September%202015'
  const spending = Keypair.random().publicKey()
  const copied = jest.fn(async (_text: string) => {})
  const qr = () => document.querySelector('[data-qr]')?.getAttribute('data-qr')
  const address = () => screen.getByRole('region', { name: 'Spending address' })
  const amount = () => screen.getByRole('spinbutton', { name: /^Amount in/ })
  const copy = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }))
    await screen.findByRole('button', { name: 'Copied' })
    return copied.mock.calls.at(-1)?.[0]
  }
  const open = async () => {
    veil(reply({}, 404))
    render(<ReceivePage />)
    await settle()
  }
  beforeEach(() => {
    copied.mockClear()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: copied }, configurable: true })
    walletLocal.setItem('veil_signer_public_key', spending)
  })

  // Breaks: people look for their address and meet an optional form before it.
  it('puts the address first, then asking for an amount, then the other rows', async () => {
    await open()
    const inOrder = [
      address(),
      screen.getByRole('region', { name: 'Ask for a set amount' }),
      screen.getByRole('button', { name: 'Copy contract address' }),
      link()!,
      screen.getByRole('link', { name: /^Earn/ }),
    ]
    inOrder.slice(1).forEach((part, i) => {
      expect(inOrder[i].compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })
    expect(inOrder.at(-1)?.getAttribute('href')).toBe('/earn')
  })

  it('shows the whole address in groups of four, and copies it bare', async () => {
    await open()
    const groups = Array.from(address().querySelectorAll('.veil-address > span'), (four) => four.textContent)
    expect(groups).toHaveLength(14)
    expect(groups.join('')).toBe(spending)
    expect(qr()).toBe(`web+stellar:pay?destination=${spending}${ON_TESTNET}`)
    expect(address().textContent).not.toContain('asks for')
    expect(screen.getByRole('button', { name: 'Share' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save QR' })).toBeTruthy()
    expect(await copy('Copy address')).toBe(spending)
  })

  it('says above the address when its key is only in this browser, with real money', async () => {
    const random = Keypair.random()
    for (const name of ['testnet', 'mainnet'] as const) {
      chosenNetwork.name = name
      walletSession.setItem('invisible_wallet_address', WALLET)
      walletLocal.setItem('veil_signer_secret', random.secret())
      localStorage.setItem(spendingKeyKindSlot(), `random ${random.publicKey()}`)
      const { unmount } = render(<ReceivePage />)
      await settle()
      const said = address().textContent!
      expect(said.includes('kept only in this browser')).toBe(name === 'mainnet')
      if (name === 'mainnet') expect(said.indexOf('kept only')).toBeLessThan(said.indexOf(random.publicKey().slice(0, 4)))
      unmount()
    }
  })

  it('asks for a set asset and amount, names the issuer, and copies the request', async () => {
    await open()
    fireEvent.change(screen.getByRole('combobox', { name: 'Asset' }), { target: { value: 'USDC' } })
    expect(address().textContent).toContain('This QR asks for USDC')
    fireEvent.change(amount(), { target: { value: '25' } })
    const issuer = getAssetIssuer('USDC', 'testnet')
    expect(address().textContent).toContain('This QR asks for 25 USDC')
    expect(address().textContent).toContain(`Issued by ${issuer}`)
    expect(screen.getByText(/^The QR now asks for/).textContent).toContain('25 USDC')
    const asked = `web+stellar:pay?destination=${spending}&amount=25&asset_code=USDC&asset_issuer=${issuer}${ON_TESTNET}`
    expect(qr()).toBe(asked)
    expect(await copy('Copy request')).toBe(asked)
  })

  it('leaves out an amount that cannot be asked for, and says so', async () => {
    await open()
    fireEvent.change(amount(), { target: { value: '-5' } })
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid amount')
    expect(qr()).toBe(`web+stellar:pay?destination=${spending}${ON_TESTNET}`)
    expect(address().textContent).not.toContain('asks for')
  })

  it('turns a picked amount of money into XLM, and a typed one goes before it', async () => {
    await open()
    const five = () => screen.getByRole('button', { name: '$5' })
    fireEvent.click(five())
    expect(five().getAttribute('aria-pressed')).toBe('true')
    expect(qr()).toBe(`web+stellar:pay?destination=${spending}&amount=25${ON_TESTNET}`)
    expect(address().textContent).toContain('This QR asks for 25 XLM')
    fireEvent.change(amount(), { target: { value: '3' } })
    expect(five().getAttribute('aria-pressed')).toBe('false')
    expect(qr()).toBe(`web+stellar:pay?destination=${spending}&amount=3${ON_TESTNET}`)
  })

  it('says that a picked amount is not asked for while XLM has no price', async () => {
    jest.mocked(fetchPrice).mockResolvedValueOnce(null)
    await open()
    fireEvent.click(screen.getByRole('button', { name: '$5' }))
    expect(screen.getByText(/^Veil has no price for XLM just now/)).toBeTruthy()
    expect(qr()).toBe(`web+stellar:pay?destination=${spending}${ON_TESTNET}`)
  })

  it('says where to get the spending address when this browser has none', async () => {
    walletLocal.removeItem('veil_signer_public_key')
    await open()
    expect(address().textContent).toContain('Set up fee-payer')
    expect(screen.getByRole('link', { name: 'Open Home' }).getAttribute('href')).toBe('/dashboard')
    expect(qr()).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Copy contract address' })).toBeTruthy()
  })
})
