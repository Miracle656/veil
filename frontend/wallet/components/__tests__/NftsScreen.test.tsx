/** The NFT page: an NFT can be opened and closed with the keyboard, and the details are a named dialog. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}))
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
jest.mock('../../lib/passkeySigner', () => ({
  getFeePayerKeypair: () => {
    throw new Error('no spending key in this test')
  },
}))
const mockFetchWalletNFTs = jest.fn()
jest.mock('../../lib/nfts', () => ({
  ...jest.requireActual('../../lib/nfts'),
  fetchWalletNFTs: (...args: unknown[]) => mockFetchWalletNFTs(...args),
}))
const mockFetchOwnedVeilIans = jest.fn()
jest.mock('../../lib/veilIansOwned', () => ({
  fetchOwnedVeilIans: (...args: unknown[]) => mockFetchOwnedVeilIans(...args),
}))
const mockSegment = jest.fn()
jest.mock('../../lib/about', () => ({
  ...jest.requireActual('../../lib/about'),
  explorerNetworkSegment: () => mockSegment(),
}))

import NFTGalleryPage from '../../app/nfts/page'
import type { NFTItem } from '../../lib/nfts'
import { walletSession } from '../../lib/walletStorage'

const WALLET = 'C' + 'A'.repeat(55)
const nft = (n: number, name: string): NFTItem => ({
  id: `token-${n}`,
  contractId: 'C' + String(n).repeat(55),
  tokenId: String(n),
  name,
  symbol: 'TEST',
  collectionName: 'Test collection',
  description: `Description of ${name}.`,
  image: null,
  attributes: [{ trait_type: 'Tier', value: 'Founder' }],
  owner: WALLET,
  standard: 'CAP-46',
})
const FIRST = nft(2, 'First Pass')
const SECOND = nft(3, 'Second Pass')

const cardButton = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const details = () => screen.queryByRole('dialog', { name: /Pass$/ })

/** Press Tab until the focus is on `target`. Fails if Tab never gets there. */
async function tabTo(user: ReturnType<typeof userEvent.setup>, target: HTMLElement) {
  for (let i = 0; i < 60; i++) {
    if (document.activeElement === target) return
    await user.tab()
  }
  expect(document.activeElement).toBe(target)
}

async function open() {
  const user = userEvent.setup()
  render(<NFTGalleryPage />)
  await screen.findByRole('button', { name: FIRST.name })
  return user
}

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', WALLET)
  mockFetchWalletNFTs.mockResolvedValue([FIRST, SECOND])
  mockFetchOwnedVeilIans.mockResolvedValue([])
  mockSegment.mockReturnValue('testnet')
})
afterEach(cleanup)

describe('opening an NFT with the keyboard', () => {
  it('opens with Tab and Enter, and closes with Enter on the close button', async () => {
    const user = await open()
    expect(details()).toBeNull()

    await tabTo(user, cardButton(SECOND.name))
    await user.keyboard('{Enter}')

    const dialog = details()!
    expect(dialog).toBeTruthy()
    expect(within(dialog).getByRole('heading', { name: SECOND.name })).toBeTruthy()
    // The focus is inside the window, on its close button.
    const close = within(dialog).getByRole('button', { name: 'Close details' })
    expect(document.activeElement).toBe(close)

    await user.keyboard('{Enter}')

    expect(details()).toBeNull()
    expect(document.activeElement).toBe(cardButton(SECOND.name))
  })

  it('opens with the space bar too', async () => {
    const user = await open()
    await tabTo(user, cardButton(FIRST.name))
    await user.keyboard(' ')
    expect(details()).toBeTruthy()
  })

  it('closes on Escape and gives the focus back to the card', async () => {
    const user = await open()
    await tabTo(user, cardButton(FIRST.name))
    await user.keyboard('{Enter}')
    expect(details()).toBeTruthy()

    await user.keyboard('{Escape}')

    expect(details()).toBeNull()
    expect(document.activeElement).toBe(cardButton(FIRST.name))
  })

  it('gives the focus back to the card that was opened, not to another', async () => {
    const user = await open()
    await user.click(cardButton(SECOND.name))
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(cardButton(SECOND.name))

    await user.click(cardButton(FIRST.name))
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(cardButton(FIRST.name))
  })
})

describe('the details window', () => {
  it('is a modal dialog named after the NFT', async () => {
    const user = await open()
    await user.click(cardButton(FIRST.name))

    const dialog = screen.getByRole('dialog', { name: FIRST.name })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    // Still a div: a <dialog> opened with showModal would cover the transfer window.
    expect(dialog.tagName).toBe('DIV')
  })

  it('still opens with a click anywhere on the card', async () => {
    const user = await open()
    await user.click(screen.getByText(`Description of ${FIRST.name}.`))
    expect(screen.getByRole('dialog', { name: FIRST.name })).toBeTruthy()
  })

  it('opens once, not twice, when the name button is clicked', async () => {
    const user = await open()
    await user.click(cardButton(FIRST.name))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('does not open when Copy is pressed', async () => {
    const user = await open()
    const writeText = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    await user.click(screen.getAllByRole('button', { name: 'Copy' })[0])

    expect(writeText).toHaveBeenCalledWith(FIRST.contractId)
    expect(details()).toBeNull()
  })

  it('closes with a click outside it, and returns the focus', async () => {
    const user = await open()
    await user.click(cardButton(FIRST.name))
    const dialog = screen.getByRole('dialog', { name: FIRST.name })

    await user.click(dialog.parentElement!)

    expect(details()).toBeNull()
    expect(document.activeElement).toBe(cardButton(FIRST.name))
  })

  it('does not close on Escape while the transfer window is open above it', async () => {
    const user = await open()
    await user.click(cardButton(FIRST.name))
    await user.click(screen.getByRole('button', { name: 'Transfer Token' }))
    const transfer = screen.getByRole('dialog', { name: /Transfer/i })
    expect(transfer).toBeTruthy()

    await user.keyboard('{Escape}')

    expect(screen.getByRole('dialog', { name: FIRST.name })).toBeTruthy()

    // With the transfer window closed, Escape closes the details again.
    await user.click(within(transfer).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: /Transfer/i })).toBeNull()
    await user.keyboard('{Escape}')
    expect(details()).toBeNull()
  })

  it.each([
    ['testnet', 'testnet'],
    ['mainnet', 'public'],
  ])('links to the %s explorer', async (_network, segment) => {
    mockSegment.mockReturnValue(segment)
    const user = await open()
    await user.click(cardButton(FIRST.name))

    const link = screen.getByRole('link', { name: /View Contract on Stellar Expert/ })
    expect(link.getAttribute('href')).toBe(`https://stellar.expert/explorer/${segment}/contract/${FIRST.contractId}`)
  })
})

describe('names for a screen reader', () => {
  it('names the search field', async () => {
    const user = await open()
    const search = screen.getByRole('textbox', { name: 'Search NFTs by name, symbol, or contract ID' })

    await user.type(search, 'second')

    expect(screen.queryByRole('button', { name: FIRST.name })).toBeNull()
    expect(cardButton(SECOND.name)).toBeTruthy()
  })

  it('names the close button with words, not only a symbol', async () => {
    const user = await open()
    await user.click(cardButton(FIRST.name))
    expect(screen.getByRole('button', { name: 'Close details' }).textContent).toBe('✕')
  })
})
