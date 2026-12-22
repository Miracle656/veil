/** The yield screen on mainnet (components/yield/LendScreen.tsx), with stand-ins for the network, the pools and the passkey. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, within } from '@testing-library/react'

jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {},
  PoolV2: {},
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 0, Withdraw: 1 },
}))
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams('') }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
const mockGroup = jest.fn()
jest.mock('../../lib/yield/venues', () => ({
  ...jest.requireActual('../../lib/yield/venues'),
  readYieldGroup: (holder: string | null) => mockGroup(holder),
}))
jest.mock('../../lib/yield/labels', () => ({ readVenueLabels: async () => [] }))
const mockFunds = jest.fn()
jest.mock('../../lib/yield/spending', () => ({ readSpendingFunds: () => mockFunds() }))
const mockMove = { putIn: jest.fn(), takeOutAll: jest.fn(), moveAll: jest.fn() }
jest.mock('../../lib/yield/move', () => ({
  putIn: (...args: unknown[]) => mockMove.putIn(...args),
  takeOutAll: (...args: unknown[]) => mockMove.takeOutAll(...args),
  moveAll: (...args: unknown[]) => mockMove.moveAll(...args),
}))
const mockSpending = jest.fn((): string | null => 'GOWNER')
jest.mock('../../lib/feePayer', () => ({ peekFeePayerAddress: () => mockSpending() }))

import YieldPage from '../../app/yield/page'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC } from '../../lib/yield/mainnet'
import { walletSession } from '../../lib/walletStorage'
import type { YieldGroup, YieldVenue } from '../../lib/yield/venues'

const USDC = 10_000_000n
const pool = (listed: { id: string; name: string }, rate: number, held = 0n, over: Partial<YieldVenue> = {}): YieldVenue => ({
  kind: 'pool',
  id: listed.id,
  asset: MAINNET_USDC.contract,
  name: listed.name,
  figures: { rate, size: 13_720_000n * USDC, free: 1_895_731n * USDC, lentOut: 0.8618, held },
  unread: null,
  status: 0,
  vault: null,
  ...over,
})
const fixed = (held = 0n, over: Partial<YieldVenue> = {}) => pool(BLEND_FIXED_V21, 0.0511, held, over)
const frozen = (held: bigint, over: Partial<YieldVenue> = {}) => pool(BLEND_FIXED_V2, 0.0000052, held, { status: 3, takeOutOnly: true, ...over })
const unread = { figures: null, unread: 'It did not answer.', status: null }
const group = (...venues: YieldVenue[]): YieldGroup => ({
  label: 'USDC',
  asset: MAINNET_USDC.contract,
  decimals: 7,
  venues,
  greyed: [],
  readAt: Date.UTC(2026, 11, 22, 7, 0),
})
const free = (venue: YieldVenue, amount: bigint): YieldVenue => ({ ...venue, figures: { ...venue.figures!, free: amount } })

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/yield')
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  mockSpending.mockReturnValue('GOWNER')
  mockGroup.mockResolvedValue(group(fixed()))
  mockFunds.mockResolvedValue({ canHold: true, usdc: 250n * USDC, xlm: 5n * USDC })
})

const opened = async (search = '?try=mainnet') => {
  window.history.replaceState(null, '', `/yield${search}`)
  const view = render(<YieldPage />)
  await screen.findByRole('heading', { name: BLEND_FIXED_V21.name, level: 3 })
  await act(async () => {})
  return view
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)) })
const type = (amount: string) => fireEvent.change(screen.getByLabelText('Amount'), { target: { value: amount } })

describe('closed on mainnet', () => {
  it('says so, and offers nothing to put in or move', async () => {
    await opened('')
    screen.getByRole('heading', { name: 'Not open on mainnet yet' })
    expect(screen.queryByLabelText('Amount')).toBeNull()
    expect(screen.queryByRole('button', { name: /put in|move|withdraw/i })).toBeNull()
  })

  it('still lets a person take out what they have, from either pool', async () => {
    mockGroup.mockResolvedValue(group(fixed(25n * USDC), frozen(40n * USDC)))
    mockMove.takeOutAll.mockResolvedValue({ hash: 'a'.repeat(64), amount: 40n * USDC })
    await opened('')
    expect(screen.queryByRole('button', { name: /move/i })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /^Fixed V2/ }))
    await press('Withdraw all of it')
    expect(mockMove.takeOutAll).toHaveBeenCalledWith(expect.objectContaining({ id: BLEND_FIXED_V2.id }))
    expect((await screen.findByRole('status')).textContent).toContain('Withdrew 40 USDC from Fixed V2 to your spending account.')
  })

  it('stays open in a browser that asked for it', async () => {
    const first = await opened()
    screen.getByLabelText('Amount')
    first.unmount()
    await opened('')
    screen.getByLabelText('Amount')
  })
})

describe('putting in', () => {
  it('says what it pays and what can happen to the money before the button', async () => {
    await opened()
    const ticket = screen.getByRole('region', { name: 'Put in or withdraw' })
    const words = ticket.textContent!
    for (const said of ['5.11% a year, estimated', 'The rate changes all the time.', 'another team’s contracts', 'Veil does not hold it or insure it, and it can be lost.', '86% of the pool is lent out now.', 'may take time']) {
      expect(words).toContain(said)
      expect(words.indexOf(said)).toBeLessThan(words.indexOf('Put in USDC'))
    }
  })

  it('sends the amount shown to Fixed v2.1', async () => {
    mockMove.putIn.mockResolvedValue({ hash: 'a'.repeat(64), amount: 20n * USDC, invested: null })
    await opened()
    type('20')
    expect(screen.getByText('1.02 USDC')).toBeTruthy()
    await press('Put in 20 USDC')
    expect(mockMove.putIn).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pool', id: BLEND_FIXED_V21.id, asset: MAINNET_USDC.contract }), 20n * USDC)
    const link = within(await screen.findByRole('status')).getByRole('link', { name: /See the transaction/ })
    expect(link.getAttribute('href')).toBe(`https://stellar.expert/explorer/public/tx/${'a'.repeat(64)}`)
  })

  it('holds a deposit to 1 to 100 USDC, and Max to the most', async () => {
    await opened()
    type('250')
    screen.getByText('A deposit is 1 to 100 USDC while Yield is new.')
    expect(button('Put in USDC').disabled).toBe(true)
    fireEvent.click(button('Max'))
    expect(button('Put in 100 USDC').disabled).toBe(false)
  })

  it('takes nothing for a pool that is not active, or could not be read', async () => {
    mockGroup.mockResolvedValue(group(fixed(0n, { status: 3 })))
    const first = await opened()
    type('20')
    screen.getByText(/Veil puts nothing into it for now/)
    expect(button('Put in USDC').disabled).toBe(true)
    first.unmount()
    mockGroup.mockResolvedValue(group(fixed(0n, unread)))
    await opened()
    type('20')
    screen.getByText(/could not be read just now, so nothing can be put in/)
    expect(button('Put in USDC').disabled).toBe(true)
  })

  it('goes into Fixed v2.1 even when the older pool pays more', async () => {
    mockMove.putIn.mockResolvedValue({ hash: 'a'.repeat(64), amount: 20n * USDC, invested: null })
    const paysMore = frozen(40n * USDC, { status: 0 })
    mockGroup.mockResolvedValue(group({ ...paysMore, figures: { ...paysMore.figures!, rate: 0.2 } }, fixed()))
    await opened()
    type('20')
    await press('Put in 20 USDC')
    expect(mockMove.putIn).toHaveBeenCalledWith(expect.objectContaining({ id: BLEND_FIXED_V21.id }), 20n * USDC)
  })

  it('never offers the older pool to put money in', async () => {
    mockGroup.mockResolvedValue(group(frozen(40n * USDC), fixed(0n, unread)))
    await opened()
    type('20')
    expect(button('Put in USDC').disabled).toBe(true)
  })
})

describe('taking out', () => {
  it('says what comes out and what stays when the pool has less free, and does not stop it', async () => {
    mockGroup.mockResolvedValue(group(free(fixed(25n * USDC), 10n * USDC)))
    mockMove.takeOutAll.mockResolvedValue({ hash: 'a'.repeat(64), amount: 99_900_000n, left: 150_100_000n })
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    screen.getByText('9.99 USDC')
    screen.getByText('15.01 USDC')
    await press('Withdraw what is free')
    expect((await screen.findByRole('status')).textContent).toContain('Withdrew 9.99 USDC from Fixed v2.1 to your spending account. 15.01 USDC stays in Fixed v2.1, earning')
  })

  it('can still be tried when nothing looks free, or the pool could not be read', async () => {
    mockGroup.mockResolvedValue(group(free(fixed(25n * USDC), 0n)))
    const first = await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    expect(button('Try to withdraw').disabled).toBe(false)
    first.unmount()
    mockGroup.mockResolvedValue(group(fixed(0n, unread)))
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    expect(button('Withdraw all of it').disabled).toBe(false)
  })

  it('can still be tried when no read of the pools came back at all', async () => {
    mockGroup.mockRejectedValue(new Error('offline'))
    await opened('')
    expect(button('Withdraw all of it').disabled).toBe(false)
  })
})

describe('money left in Fixed V2', () => {
  it('is one line with what it would earn on their own amount, and one button that moves it', async () => {
    mockGroup.mockResolvedValue(group(fixed(), frozen(40n * USDC)))
    mockMove.moveAll.mockResolvedValue({ status: 'moved', amount: 40n * USDC, withdrawHash: 'a'.repeat(64), depositHash: 'b'.repeat(64), invested: null })
    await opened()
    const old = screen.getByRole('region', { name: 'Your money in Fixed V2' })
    expect(old.textContent).toContain(
      '40.00 USDC is in Fixed V2, an older pool that pays 0.00% a year now. In Fixed v2.1 it would earn about 2.04 USDC more in a year, at today’s rate.',
    )
    expect(within(old).getAllByRole('button')).toHaveLength(1)
    await press('Move it to Fixed v2.1')
    expect(mockMove.moveAll).toHaveBeenCalledWith(expect.objectContaining({ id: BLEND_FIXED_V2.id }), expect.objectContaining({ id: BLEND_FIXED_V21.id }))
  })

  it('moves 100 at a time when there is more', async () => {
    mockGroup.mockResolvedValue(group(fixed(), frozen(250n * USDC)))
    mockMove.moveAll.mockResolvedValue({ status: 'withdraw-failed', error: 'No.' })
    await opened()
    await press('Move 100 USDC to Fixed v2.1')
    expect(mockMove.moveAll.mock.calls[0][2]).toBe(100n * USDC)
  })

  it('offers no move when Fixed v2.1 takes no deposits, and says it can be withdrawn', async () => {
    mockGroup.mockResolvedValue(group(fixed(0n, { status: 4 }), frozen(40n * USDC)))
    await opened()
    const old = screen.getByRole('region', { name: 'Your money in Fixed V2' })
    expect(within(old).queryByRole('button')).toBeNull()
    expect(old.textContent).toContain('You can withdraw it.')
  })
})

it('says no testnet words, whatever is on it', async () => {
  mockGroup.mockResolvedValue(group(fixed(25n * USDC), frozen(40n * USDC)))
  for (const search of ['', '?try=mainnet']) {
    localStorage.clear()
    const { container, unmount } = await opened(search)
    // "Tested with real money" is what mainnet is waiting for.
    expect(container.textContent!.replace('been tested with real money', '')).not.toMatch(/test|DeFindex|Spectra|vault/i)
    unmount()
  }
})
