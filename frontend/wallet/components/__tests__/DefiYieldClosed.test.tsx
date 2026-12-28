/** What the DeFi overview and Yield's own page say on mainnet while Yield is closed to the public. DefiYieldOpen has the other half. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen } from '@testing-library/react'

jest.mock('../../lib/yield/openToAll', () => ({ MAINNET_OPEN_TO_ALL: false }))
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

it('the overview does not say that Yield lends real USDC', async () => {
  render(<DefiPage />)
  await act(async () => {})
  // Breaks: a person with real USDC lent out through Yield reads that Yield runs on testnet.
  expect(facts()).toContain('Yield is closed for now. You can still take out what you have in, with your passkey')
  expect(facts()).toContain('Perps and Agent limits run on testnet')
  expect(facts().join(' ')).not.toContain('Yield lends')
  expect(screen.getByRole('region', { name: 'Yield' }).textContent).toContain('Closed for now')
})

it('Yield’s page says it is closed for now, and that money can still come out', async () => {
  const { container } = render(await DefiFeaturePage({ params: Promise.resolve({ feature: 'yield' }) }))
  await act(async () => {})
  expect(facts()[0]).toBe('Closed on mainnet for now')
  screen.getByRole('heading', { name: 'It can be lost' })
  expect(screen.getByRole('link', { name: 'Open Yield' }).getAttribute('href')).toBe('/yield')
  expect(container.textContent).not.toMatch(/test|DeFindex|Spectra|vault/i)
  expect(container.querySelector('.veil-today')?.textContent).toBe(
    'It is closed to the public for now, so nothing can be put in. Veil tried it with real money on 22 December 2026: 1 USDC ' +
      'in, and out again. You can still take out what you have lent, with your passkey.',
  )
})
