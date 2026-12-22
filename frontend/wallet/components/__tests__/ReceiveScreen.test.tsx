/** Receive (app/receive): when it offers to bring USDC in from another chain. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen, waitFor } from '@testing-library/react'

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

import ReceivePage from '../../app/receive/page'
import { MAINNET_SOURCE_CHAINS } from '../../lib/cctpChains'
import { walletSession } from '../../lib/walletStorage'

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
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
})

it('offers Base Sepolia on testnet, without asking Veil', async () => {
  const requests = veil(reply({}, 404))
  render(<ReceivePage />)
  expect(link()?.getAttribute('href')).toBe('/receive/other-chain')
  expect(link()?.textContent).toContain('Bring USDC from Base Sepolia.')
  await settle()
  expect(requests.mock.calls.map(([url]) => url).filter((url) => url.includes('/api/cctp'))).toEqual([])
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
