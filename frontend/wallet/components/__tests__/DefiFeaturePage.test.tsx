/** The DeFi overview (app/defi) and a DeFi screen's own page (app/defi/[feature]): what they say is true on the network the wallet is on. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, render, screen, waitFor, within } from '@testing-library/react'

jest.mock('next/navigation', () => ({ notFound: jest.fn() }))
// Yield closed to the public on mainnet. DefiYieldClosed and DefiYieldOpen hold what its own page says.
jest.mock('../../lib/yield/openToAll', () => ({ MAINNET_OPEN_TO_ALL: false }))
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
import { defiFeature } from '../../lib/defiFeatures'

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
  within(screen.getByRole('list', { name: /^(Chains it can come from|Which chains are open)$/ }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)
/** Every mainnet chain, with these open and the rest marked as coming, in the order they are shown. */
const mainnetChains = (...opened: string[]) => [
  ...opened,
  ...['Ethereum', 'Arbitrum', 'OP Mainnet', 'Polygon', 'Avalanche', 'Unichain', 'Linea', 'World Chain']
    .filter((name) => !opened.some((o) => o.startsWith(name)))
    .map((name) => `${name}Soon, not available yet`),
]
const TEST_CHAINS = SOURCE_CHAINS.map(({ name, fast }) => `${name}${fast ? 'Fast' : 'No fee'}`)

describe('Cross-chain’s own page', () => {
  it('shows the nine test chains on testnet, asks Veil nothing, and does not say mainnet is not built', async () => {
    const container = await showFeature('cross-chain')
    expect(factsOf(container)).toEqual([
      'Runs on Stellar’s testnet',
      'Test money only',
      'On mainnet, open only while Veil delivers there',
    ])
    expect(container.querySelector('.veil-lead')?.textContent).toBe(crossChain.plan)
    expect(container.querySelector('.veil-today')?.textContent).toBe(crossChain.works?.now)
    expect(screen.getByRole('heading', { name: 'Nine test chains to come from' })).not.toBeNull()
    expect(chainsShown()).toEqual(TEST_CHAINS)
    expect(container.textContent).not.toMatch(/not built/)
    expect(requests).not.toHaveBeenCalled()
  })

  it('says on mainnet what is true there, with the chains Veil has open, then the others as coming, and no test chain', async () => {
    chosenNetwork.name = 'mainnet'
    answer = () => open('Base', 'Polygon')
    const container = await showFeature('cross-chain')
    await waitFor(() => expect(chainsShown()).toEqual(mainnetChains('BaseFast', 'PolygonNo fee')))
    expect(requests).toHaveBeenCalledWith('/api/cctp/deliver?network=mainnet', { cache: 'no-store' })
    expect(screen.getByRole('heading', { name: 'Which chains are open' })).not.toBeNull()
    expect(container.textContent).toContain('issues it on Stellar, less its fee if you choose Fast.')
    expect(container.textContent).not.toMatch(/same amount/)
    expect(factsOf(container)).toEqual(['Real USDC, 1 to 100 at a time', 'Only for Veil wallets', 'Real transfers delivered from Base'])
    expect(container.querySelector('.veil-lead')?.textContent).toBe(crossChain.works?.mainnet?.plan)
    expect(container.querySelector('.veil-today')?.textContent).toBe(crossChain.works?.mainnet?.now)
    expect(container.textContent).not.toMatch(NOT_OF_MAINNET)
    expect(container.textContent).not.toMatch(/testnet/)
    // Nothing in the list, open or not, is there to be pressed.
    const list = screen.getByRole('list', { name: 'Which chains are open' })
    expect(list.querySelector('button, a, [tabindex]')).toBeNull()
    expect(Array.from(list.querySelectorAll('.is-soon'), (li) => li.children[1].textContent)).toEqual([
      'Ethereum', 'Arbitrum', 'OP Mainnet', 'Avalanche', 'Unichain', 'Linea', 'World Chain',
    ])
  })

  it('shows no chains while mainnet is closed, and says so', async () => {
    chosenNetwork.name = 'mainnet'
    answer = () => reply({ error: 'Closed.', network: 'mainnet', code: 'closed' }, 503)
    await showFeature('cross-chain')
    await screen.findByText('None right now: Veil is not bringing in USDC from other chains on mainnet.')
    expect(document.querySelector('.veil-chainlist')).toBeNull()
    expect(document.body.textContent).not.toMatch(/Soon/)
  })

  it('says when Veil cannot be reached, which is not closed, and asks again', async () => {
    chosenNetwork.name = 'mainnet'
    answer = () => reply({ error: 'The network could not be reached. Try again.' }, 502)
    jest.useFakeTimers()
    try {
      await showFeature('cross-chain')
      await screen.findByText('Veil could not reach its server to ask which chains are open. It will ask again.')
      expect(screen.queryByText(/^None right now/)).toBeNull()
      expect(document.querySelector('.veil-chainlist')).toBeNull()
      answer = () => open('Base')
      await act(async () => {
        jest.advanceTimersByTime(5_000)
      })
      await waitFor(() => expect(chainsShown()).toEqual(mainnetChains('BaseFast')))
    } finally {
      jest.useRealTimers()
    }
  })
})

it('leaves a screen that runs on testnet only as it was, on mainnet too', async () => {
  chosenNetwork.name = 'mainnet'
  expect(factsOf(await showFeature('agent-limits'))).toEqual([
    'Runs on Stellar’s testnet',
    'Test XLM only',
    'Mainnet is not built yet',
  ])
})

it('compares two places for Yield on testnet beside Spectra, and says mainnet is closed for now', async () => {
  const container = await showFeature('yield')
  expect(factsOf(container)).toEqual(['Runs on Stellar’s testnet', 'Test money only', 'Closed on mainnet for now'])
  const listed = within(screen.getByRole('list', { name: 'The places it compares' })).getAllByRole('listitem')
  expect(listed.map((item) => item.querySelector('strong')?.textContent)).toEqual(['Testnet v2.1', 'DeFindex USDC vault', 'Spectra'])
})

// Breaks: pools, open on mainnet, are left out of the DeFi screens or said to be a test there.
describe('Liquidity pools’ own page', () => {
  it('says on testnet that it is all test money, and that mainnet is open', async () => {
    const container = await showFeature('pools')
    expect(factsOf(container)).toEqual(['Runs on Stellar’s testnet', 'Test money only', 'Open on mainnet'])
    expect(container.querySelector('.veil-lead')?.textContent).toMatch(/^Put test XLM and another test token/)
    expect(screen.getByRole('link', { name: 'See the pools' }).getAttribute('href')).toBe('/pools')
  })

  it('says on mainnet that the money is real, and that less can come back', async () => {
    chosenNetwork.name = 'mainnet'
    const container = await showFeature('pools')
    expect(factsOf(container)).toEqual(['Open on mainnet', 'Real money, and you can get back less', 'Only tokens Veil has checked'])
    screen.getByRole('heading', { name: 'You can get back less' })
    expect(container.textContent).not.toMatch(NOT_OF_MAINNET)
  })
})

describe('the DeFi overview', () => {
  it('says on testnet that it is a testnet, and what of it is open on mainnet', () => {
    const { container } = render(<DefiPage />)
    expect(factsOf(container)).toEqual(['Runs on Stellar’s testnet', 'Test money only', 'Open on mainnet: Cross-chain and Liquidity pools'])
    expect(chainsShown()).toEqual(TEST_CHAINS)
    expect(screen.getByRole('list', { name: 'Chains it can come from' }).className).not.toMatch(/is-short/)
    expect(requests).not.toHaveBeenCalled()
  })

  it('says on mainnet that Cross-chain moves real USDC, and lists the chain open there above the eight that are not', async () => {
    chosenNetwork.name = 'mainnet'
    const { container } = render(<DefiPage />)
    await waitFor(() => expect(chainsShown()).toEqual(mainnetChains('BaseFast')))
    // Nine chains fill the box made for nine.
    expect(screen.getByRole('list', { name: 'Which chains are open' }).className).not.toMatch(/is-short/)
    expect(factsOf(container)).toEqual([
      'Cross-chain takes real USDC, to Veil wallets',
      'Cross-chain: real transfers delivered from Base',
      'Liquidity pools take real tokens, only those Veil has checked',
      'Yield is closed for now. You can still take out what you have in, with your passkey',
      'Perps and Agent limits run on testnet',
    ])
    expect(container.querySelector('.veil-hero')?.textContent).not.toMatch(NOT_OF_MAINNET)
    expect(screen.getByRole('region', { name: 'Cross-chain' }).textContent).not.toMatch(NOT_OF_MAINNET)
  })
})
