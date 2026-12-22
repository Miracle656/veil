/** The DeFi overview (app/defi) and a DeFi screen's own page (app/defi/[feature]): what they say is true on the network the wallet is on. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen, waitFor, within } from '@testing-library/react'

jest.mock('next/navigation', () => ({ notFound: jest.fn() }))
// The wallet's network, which a test can turn to mainnet.
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  return { ...real, chosen, getNetwork: () => real.NETWORKS[chosen.name], getNetworkName: () => chosen.name }
})
// Perps reads its live figures from the network, and has tests of its own.
jest.mock('../defi/PerpsShowcase', () => ({
  PerpsLiveProvider: ({ children }: { children: React.ReactNode }) => children,
  PerpsPanel: () => null,
  PerpsTryout: () => null,
  PerpsReadings: () => null,
  PerpsFees: () => null,
}))

import DefiPage from '../../app/defi/page'
import DefiFeaturePage from '../../app/defi/[feature]/page'
import { MAINNET_SOURCE_CHAINS, SOURCE_CHAINS } from '../../lib/cctpChains'
import { CROSS_CHAIN_TRIED, defiFeature } from '../../lib/defiFeatures'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

const crossChain = defiFeature('cross-chain')!
/** Words that are only true of testnet, or of no network any more. */
const NOT_OF_MAINNET = /Sepolia|Fuji|Amoy|test chain|test dollars|not built yet/i

const reply = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body })
const open = (...names: string[]) =>
  reply({
    relayer: 'G',
    network: 'mainnet',
    sources: MAINNET_SOURCE_CHAINS.filter((c) => names.includes(c.name)).map(({ name, domain }) => ({ name, domain, fastFeeBps: null })),
  })
/** Veil's server, answering every question with what `answer` gives. */
let answer: () => ReturnType<typeof reply>
let requests: jest.Mock

beforeEach(() => {
  chosenNetwork.name = 'testnet'
  answer = () => open('Base')
  requests = jest.fn(async () => answer())
  Object.assign(globalThis, { fetch: requests })
})

const showFeature = async (slug: string) => render(await DefiFeaturePage({ params: Promise.resolve({ feature: slug }) })).container
const factsOf = (container: HTMLElement) => Array.from(container.querySelectorAll('.veil-facts li'), (li) => li.textContent)
const chainsShown = () =>
  within(screen.getByRole('list', { name: 'Chains it can come from' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)
const TEST_CHAINS = SOURCE_CHAINS.map(({ name, fast }) => `${name}${fast ? 'Fast' : 'No fee'}`)

describe('Cross-chain’s own page', () => {
  it('shows the nine test chains on testnet, asks Veil nothing, and does not say mainnet is not built', async () => {
    const container = await showFeature('cross-chain')
    expect(factsOf(container)).toEqual([
      'Runs on Stellar’s testnet',
      'Test dollars only',
      'On mainnet, open only while Veil delivers there',
    ])
    expect(container.querySelector('.veil-lead')?.textContent).toBe(crossChain.plan)
    expect(container.querySelector('.veil-today')?.textContent).toBe(crossChain.works?.now)
    expect(screen.getByRole('heading', { name: 'Nine test chains to come from' })).not.toBeNull()
    expect(chainsShown()).toEqual(TEST_CHAINS)
    expect(container.textContent).not.toMatch(/not built/)
    expect(requests).not.toHaveBeenCalled()
  })

  it('says on mainnet what is true there, with the chains Veil has open and no test chain', async () => {
    chosenNetwork.name = 'mainnet'
    answer = () => open('Base', 'Polygon')
    const container = await showFeature('cross-chain')
    await waitFor(() => expect(chainsShown()).toEqual(['BaseFast', 'PolygonNo fee']))
    expect(requests).toHaveBeenCalledWith('/api/cctp/deliver?network=mainnet', { cache: 'no-store' })
    expect(screen.getByRole('heading', { name: 'The chains open now' })).not.toBeNull()
    expect(container.textContent).toContain('issues it on Stellar, less its fee if you choose Fast.')
    expect(container.textContent).not.toMatch(/same amount/)
    expect(factsOf(container)).toEqual(['Real USDC, 1 to 100 at a time', 'Only to Veil wallets', 'Not yet tried with real money'])
    expect(container.querySelector('.veil-lead')?.textContent).toBe(crossChain.works?.mainnet?.plan)
    expect(container.querySelector('.veil-today')?.textContent).toBe(crossChain.works?.mainnet?.now)
    expect(container.textContent).not.toMatch(NOT_OF_MAINNET)
    expect(container.textContent).not.toMatch(/testnet|Ethereum/)
  })

  it('shows no chains while mainnet is closed, and says so', async () => {
    chosenNetwork.name = 'mainnet'
    answer = () => reply({ error: 'Closed.', network: 'mainnet', code: 'closed' }, 503)
    await showFeature('cross-chain')
    await screen.findByText('None right now: Veil is not bringing in USDC from other chains on mainnet.')
    expect(screen.queryByRole('list', { name: 'Chains it can come from' })).toBeNull()
  })

  it('says when Veil cannot be reached, which is not closed, and asks again', async () => {
    chosenNetwork.name = 'mainnet'
    answer = () => reply({ error: 'The network could not be reached. Try again.' }, 502)
    jest.useFakeTimers()
    try {
      await showFeature('cross-chain')
      await screen.findByText('Veil could not reach its server to ask which chains are open. It will ask again.')
      expect(screen.queryByText(/^None right now/)).toBeNull()
      answer = () => open('Base')
      await act(async () => {
        jest.advanceTimersByTime(5_000)
      })
      await waitFor(() => expect(chainsShown()).toEqual(['BaseFast']))
    } finally {
      jest.useRealTimers()
    }
  })
})

it('leaves a screen that runs on testnet only as it was, on mainnet too', async () => {
  chosenNetwork.name = 'mainnet'
  expect(factsOf(await showFeature('agent-limits'))).toEqual([
    'Runs on Stellar’s testnet',
    'Test dollars only',
    'Mainnet is not built yet',
  ])
})

describe('the DeFi overview', () => {
  it('says on testnet that it is a testnet, and what of it is built on mainnet', () => {
    const { container } = render(<DefiPage />)
    expect(factsOf(container)).toEqual(['Runs on Stellar’s testnet', 'Test dollars only', 'On mainnet, only Cross-chain is built'])
    expect(chainsShown()).toEqual(TEST_CHAINS)
    expect(screen.getByRole('list', { name: 'Chains it can come from' }).className).not.toMatch(/is-short/)
    expect(requests).not.toHaveBeenCalled()
  })

  it('says on mainnet that Cross-chain moves real USDC, and lists only the chains open there', async () => {
    chosenNetwork.name = 'mainnet'
    const { container } = render(<DefiPage />)
    await waitFor(() => expect(chainsShown()).toEqual(['BaseFast']))
    // One chain is not given the tall box made for nine.
    expect(screen.getByRole('list', { name: 'Chains it can come from' }).className).toMatch(/ is-short$/)
    expect(factsOf(container)).toEqual([
      'Cross-chain takes real USDC, to Veil wallets',
      CROSS_CHAIN_TRIED,
      'Everything else here runs on testnet',
    ])
    expect(container.querySelector('.veil-hero')?.textContent).not.toMatch(NOT_OF_MAINNET)
    expect(screen.getByRole('region', { name: 'Cross-chain' }).textContent).not.toMatch(NOT_OF_MAINNET)
  })
})
