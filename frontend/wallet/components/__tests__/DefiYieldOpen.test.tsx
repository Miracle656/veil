/** What the DeFi overview and Yield's own page say on mainnet while Yield is open to everyone. DefiYieldClosed has the other half. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen, within } from '@testing-library/react'

jest.mock('../../lib/yield/openToAll', () => ({ MAINNET_OPEN_TO_ALL: true }))
jest.mock('next/navigation', () => ({ notFound: jest.fn() }))
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
jest.mock('../defi/PerpsShowcase', () => ({
  PerpsLiveProvider: ({ children }: { children: React.ReactNode }) => children,
  PerpsPanel: () => null,
  PerpsTryout: () => null,
  PerpsReadings: () => null,
  PerpsFees: () => null,
}))

import DefiPage from '../../app/defi/page'
import DefiFeaturePage from '../../app/defi/[feature]/page'

beforeEach(() => {
  Object.assign(globalThis, { fetch: jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })) })
})
const facts = () => Array.from(document.querySelectorAll('.veil-facts li'), (li) => li.textContent)

it('the overview says that Yield lends real USDC, and how much', async () => {
  render(<DefiPage />)
  await act(async () => {})
  expect(facts()).toEqual([
    'Cross-chain takes real USDC, to Veil wallets',
    'Cross-chain: real transfers delivered from Base',
    'Liquidity pools take real tokens, only those Veil has checked',
    'Yield lends real USDC, 1 to 100 at a time',
    'Perps and Agent limits run on testnet',
  ])
  expect(screen.getByRole('region', { name: 'Yield' }).textContent).toMatch(/Blend lending poolOpen$/)
})

it('Yield’s page says it is open, and names the one pool it lends to', async () => {
  const { container } = render(await DefiFeaturePage({ params: Promise.resolve({ feature: 'yield' }) }))
  await act(async () => {})
  expect(facts()[0]).toBe('Open on mainnet')
  expect(within(screen.getByRole('list', { name: 'Where it goes' })).getAllByRole('listitem')).toHaveLength(1)
  screen.getByRole('heading', { name: 'It can be lost' })
  expect(screen.getByRole('link', { name: 'Open Yield' }).getAttribute('href')).toBe('/yield')
  expect(container.textContent).not.toMatch(/test|DeFindex|Spectra|vault/i)
})
