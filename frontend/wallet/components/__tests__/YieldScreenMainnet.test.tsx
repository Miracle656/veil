/**
 * The yield screen on mainnet (components/yield/LendScreen.tsx), with stand-ins
 * for the network, the pools and the passkey. The browser is one that never saw
 * the ?try=mainnet link, unless a test says so.
 */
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
const mockMove = { putIn: jest.fn(), takeOutAll: jest.fn(), moveAll: jest.fn(), finishMove: jest.fn(), sentOutcome: jest.fn(), readFee: jest.fn() }
jest.mock('../../lib/yield/move', () => ({
  putIn: (...args: unknown[]) => mockMove.putIn(...args),
  takeOutAll: (...args: unknown[]) => mockMove.takeOutAll(...args),
  moveAll: (...args: unknown[]) => mockMove.moveAll(...args),
  finishMove: (...args: unknown[]) => mockMove.finishMove(...args),
  sentOutcome: (...args: unknown[]) => mockMove.sentOutcome(...args),
  readFee: (...args: unknown[]) => mockMove.readFee(...args),
}))
/** Stands in for the line in lib/yield/openToAll.ts. Open to everyone, unless a test closes it. */
const mockLine = { open: true }
jest.mock('../../lib/yield/openToAll', () => ({
  get MAINNET_OPEN_TO_ALL() {
    return mockLine.open
  },
}))
const mockSpending = jest.fn((): string | null => 'GOWNER')
const mockOnlyHere = jest.fn(() => false)
const mockNoPasskey = jest.fn(() => false)
jest.mock('../../lib/feePayer', () => ({
  peekFeePayerAddress: () => mockSpending(),
  spendingKeyOnlyHere: () => mockOnlyHere(),
  keyOnlyHereText: () => 'The key is only in this browser.',
  hasNoPasskeyHere: () => mockNoPasskey(),
  NO_PASSKEY_HERE: 'This wallet has no passkey here.',
}))

import YieldPage from '../../app/yield/page'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC } from '../../lib/yield/mainnet'
import { walletSession } from '../../lib/walletStorage'
import { forgetHalfMove, halfMoveOf, keepHalfMove, type HalfMove } from '../../lib/yield/unfinished'
import type { YieldGroup, YieldVenue } from '../../lib/yield/venues'

const USDC = 10_000_000n
const pool = (listed: { id: string; name: string }, rate: number, held = 0n, over: Partial<YieldVenue> = {}): YieldVenue => ({
  kind: 'pool',
  id: listed.id,
  asset: MAINNET_USDC.contract,
  name: listed.name,
  figures: { rate, size: 13_720_000n * USDC, free: 1_895_731n * USDC, lentOut: 0.8618, held, topLender: 0.9314 },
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
  mockOnlyHere.mockReturnValue(false)
  mockLine.open = true
  mockGroup.mockResolvedValue(group(fixed()))
  mockMove.readFee.mockResolvedValue(625_602n)
  mockFunds.mockResolvedValue({ canHold: true, usdc: 250n * USDC, xlm: 5n * USDC })
})

const opened = async (search = '') => {
  window.history.replaceState(null, '', `/yield${search}`)
  const view = render(<YieldPage />)
  await screen.findByRole('heading', { name: BLEND_FIXED_V21.name, level: 3 })
  await act(async () => {})
  return view
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)) })
const type = (amount: string) => fireEvent.change(screen.getByLabelText('Amount'), { target: { value: amount } })

describe('closed to the public', () => {
  beforeEach(() => {
    mockLine.open = false
  })

  it('says it is closed, and offers nothing to put in or move', async () => {
    await opened()
    screen.getByRole('heading', { name: 'Closed on mainnet for now' })
    expect(screen.queryByLabelText('Amount')).toBeNull()
    expect(screen.queryByRole('button', { name: /put in|move|withdraw/i })).toBeNull()
  })

  it('still lets a person take out what they have, from either pool', async () => {
    mockGroup.mockResolvedValue(group(fixed(25n * USDC), frozen(40n * USDC)))
    mockMove.takeOutAll.mockResolvedValue({ hash: 'a'.repeat(64), amount: 40n * USDC })
    await opened()
    expect(screen.queryByRole('button', { name: /move/i })).toBeNull()
    expect(screen.getByRole('region', { name: 'Your money in Fixed V2' }).textContent).toContain('You can withdraw it now, and move it once Yield opens on mainnet.')
    fireEvent.click(screen.getByRole('radio', { name: /^Fixed V2/ }))
    await press('Withdraw all of it')
    expect(mockMove.takeOutAll).toHaveBeenCalledWith(expect.objectContaining({ id: BLEND_FIXED_V2.id }))
    expect((await screen.findByRole('status')).textContent).toContain('Withdrew 40 USDC from Fixed V2 to your spending account.')
  })

  it('can still be tried when no read of the pools came back at all', async () => {
    mockGroup.mockRejectedValue(new Error('offline'))
    await opened()
    expect(button('Withdraw all of it').disabled).toBe(false)
  })

  it('never stops a withdrawal for the XLM it may lack, and says so', async () => {
    mockFunds.mockResolvedValue({ canHold: true, usdc: 0n, xlm: 0n })
    mockGroup.mockResolvedValue(group(fixed(25n * USDC)))
    await opened()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)) })
    expect(screen.getByRole('region', { name: 'Yield on mainnet' }).textContent).toContain('You need about 0.0626 XLM free for this, and your spending account has 0.')
    expect(button('Withdraw all of it').disabled).toBe(false)
  })

  it('stays open in a browser that asked for it', async () => {
    const first = await opened('?try=mainnet')
    screen.getByLabelText('Amount')
    first.unmount()
    await opened()
    screen.getByLabelText('Amount')
  })
})

it('reads the same with ?try=mainnet as without it, while it is open to everyone', async () => {
  const words = []
  for (const search of ['', '?try=mainnet']) {
    localStorage.clear()
    const { container, unmount } = await opened(search)
    screen.getByLabelText('Amount')
    words.push(container.textContent)
    unmount()
  }
  expect(words[1]).toBe(words[0])
})

describe('putting in', () => {
  it('says what it pays and what can happen to the money before the button', async () => {
    await opened()
    const ticket = screen.getByRole('region', { name: 'Put in or withdraw' })
    const words = ticket.textContent!
    for (const said of ['5.11% a year, estimated', 'The rate changes all the time.', 'another team’s contracts', 'Veil does not hold it or insure it, and it can be lost.', '86% of the pool is lent out, and 1.9 million USDC is free to take out now.', 'you may have to wait to take yours back', 'One lender holds 93% of this pool. If it takes its money out, others may have to wait for borrowers to pay back.', 'You need about 0.14 XLM free: the fee now, and one to take it out again.']) {
      expect(words).toContain(said)
      expect(words.indexOf(said)).toBeLessThan(words.indexOf('Put in USDC'))
    }
  })

  it('sends the amount shown to Fixed v2.1', async () => {
    mockMove.putIn.mockResolvedValue({ hash: 'a'.repeat(64), amount: 20n * USDC, invested: null })
    await opened()
    type('20')
    screen.getByText('Earns in a year at that rate')
    screen.getByText('1.02 USDC')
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
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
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
    expect(old.textContent).toContain('It cannot be moved just now. You can withdraw it.')
  })
})

describe('what it costs, said before the button', () => {
  const wait = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)) })
  const ticket = () => screen.getByRole('region', { name: 'Put in or withdraw' }).textContent!

  it('is the simulated fee for a deposit, and twice it to have free', async () => {
    await opened()
    expect(ticket()).toContain('Network feeabout 0.07 XLM')
    type('20')
    await wait()
    expect(mockMove.readFee).toHaveBeenCalledWith('put', expect.objectContaining({ id: BLEND_FIXED_V21.id }), 'GOWNER', 20n * USDC)
    expect(ticket()).toContain('Network feeup to 0.0626 XLM')
    expect(ticket()).toContain('You need 0.1252 XLM free: the fee now, and one to take it out again.')
  })

  it('stops a deposit and a move without the XLM for it, and says what is there', async () => {
    mockFunds.mockResolvedValue({ canHold: true, usdc: 50n * USDC, xlm: 0n })
    mockGroup.mockResolvedValue(group(fixed(), frozen(40n * USDC)))
    await opened()
    type('20')
    expect(ticket()).toContain('You need about 0.14 XLM free: the fee now, and one to take it out again. Your spending account has 0.')
    expect(button('Put in 20 USDC').disabled).toBe(true)
    expect(button('Move it to Fixed v2.1').disabled).toBe(true)
  })

  it('never stops a withdrawal, and says what it may lack', async () => {
    mockFunds.mockResolvedValue({ canHold: true, usdc: 0n, xlm: 0n })
    mockGroup.mockResolvedValue(group(fixed(25n * USDC)))
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    await wait()
    expect(ticket()).toContain('Network feeup to 0.0626 XLM')
    expect(ticket()).toContain('You need about 0.0626 XLM free for this, and your spending account has 0.')
    expect(button('Withdraw all of it').disabled).toBe(false)
  })

  it('says the transaction that lets the account hold USDC, and what it locks, before and after', async () => {
    mockFunds.mockResolvedValue({ canHold: false, usdc: 0n, xlm: 3n * USDC })
    mockGroup.mockResolvedValue(group(fixed(25n * USDC)))
    mockMove.takeOutAll.mockResolvedValue({ hash: 'a'.repeat(64), amount: 25n * USDC, trustlineHash: 'b'.repeat(64) })
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    const words = ticket()
    const said = 'Two transactions, approved with your passkey once: the first lets your spending account hold USDC, which locks 0.5 XLM'
    expect(words).toContain(said)
    expect(words.indexOf(said)).toBeLessThan(words.indexOf('Withdraw all of it'))
    await press('Withdraw all of it')
    const after = await screen.findByRole('status')
    expect(after.textContent).toContain('It took two transactions: the first lets your spending account hold USDC, which locks 0.5 XLM.')
    expect(within(after).getAllByRole('link').map((a) => a.getAttribute('href')!.slice(-64))).toEqual(['b'.repeat(64), 'a'.repeat(64)])
  })
})

describe('what the older pool’s line says of a move', () => {
  const old = () => screen.getByRole('region', { name: 'Your money in Fixed V2' })

  it('is the way through the spending account, what happens if the second fails, and the fees', async () => {
    mockGroup.mockResolvedValue(group(fixed(), frozen(40n * USDC)))
    await opened()
    for (const said of [
      'out of Fixed V2 into your spending account, then into Fixed v2.1. If the second fails, your USDC waits in your spending account.',
      'One lender holds 93% of Fixed v2.1.',
      'Network fees: about 0.14 XLM for the two. You need about 0.21 XLM free',
    ]) expect(old().textContent).toContain(said)
    expect(old().textContent).not.toContain('at a time while Yield is new')
  })

  it('says it is too little to move, not that it cannot be moved just now', async () => {
    mockGroup.mockResolvedValue(group(fixed(), frozen(USDC / 2n)))
    await opened()
    expect(old().textContent).toContain('A move is at least 1 USDC while Yield is new, so this cannot be moved. You can withdraw it.')
    expect(old().textContent).not.toContain('just now')
  })

  it('says what is free when that cuts the move, and the limit only when the limit does', async () => {
    mockGroup.mockResolvedValue(group(fixed(), free(frozen(50n * USDC), 10n * USDC)))
    const first = await opened()
    expect(old().textContent).toContain('Only 9.99 USDC is free to come out now. The rest is lent out.')
    expect(old().textContent).not.toContain('100 USDC at a time')
    first.unmount()
    mockGroup.mockResolvedValue(group(fixed(), frozen(250n * USDC)))
    await opened()
    expect(old().textContent).toContain('100 USDC at a time while Yield is new.')
  })
})

describe('the largest lender', () => {
  const shown = async (topLender: number | null) => {
    const venue = fixed()
    mockGroup.mockResolvedValue(group({ ...venue, figures: { ...venue.figures!, topLender } }))
    const view = await opened()
    const words = screen.getByRole('region', { name: 'Put in or withdraw' }).textContent!
    view.unmount()
    return words
  }
  it('is named with its share from half of the pool up, and in general words when that is not read', async () => {
    expect(await shown(0.5)).toContain('One lender holds 50% of this pool.')
    for (const share of [0.49, null]) {
      const words = await shown(share)
      expect(words).not.toContain('One lender')
      expect(words).toContain('If nearly all of this pool is lent out, or large lenders leave, you may have to wait to take yours back.')
    }
  })
})

describe('a pool that could not be read', () => {
  it('is named, open or closed, with a way to read it again', async () => {
    for (const open of [true, false]) {
      mockLine.open = open
      mockGroup.mockResolvedValue(group(fixed(), frozen(0n, unread)))
      const view = await opened()
      const said = screen.getByText('Fixed V2 could not be read just now, so what you have there is not shown.')
      // Nor is the total a zero.
      if (open) within(screen.getByRole('group', { name: 'Yours, lent out' })).getByText('—')
      mockGroup.mockResolvedValue(group(fixed(), frozen(40n * USDC)))
      await act(async () => { fireEvent.click(within(said.parentElement!).getByRole('button', { name: 'Try again' })) })
      expect(screen.queryByText(/could not be read just now, so/)).toBeNull()
      screen.getByRole('region', { name: 'Your money in Fixed V2' })
      view.unmount()
    }
  })
})

describe('a move that is not finished', () => {
  const v21 = { kind: 'pool' as const, id: BLEND_FIXED_V21.id, asset: MAINNET_USDC.contract }
  const move = (over: Partial<HalfMove> = {}): HalfMove => ({
    fromName: 'Fixed V2', to: v21, toName: 'Fixed v2.1', amount: 40n * USDC, withdrawHash: 'a'.repeat(64), first: null, error: 'It failed.', sent: null, ...over,
  })
  const notice = () => screen.queryByRole('region', { name: /^A move (stopped halfway|is not confirmed yet)$/ })
  beforeEach(() => {
    mockGroup.mockResolvedValue(group(fixed(), frozen(250n * USDC)))
    mockMove.sentOutcome.mockResolvedValue('not-yet')
  })

  it.each([
    ['the first is not confirmed', move({ first: { validUntil: null }, error: '' })],
    ['the second is not made', move()],
    ['the second is not confirmed', move({ sent: { hash: 'c'.repeat(64), validUntil: null } })],
  ])('when %s, stops another move and more into the same pool, and not a withdrawal', async (_which, kept) => {
    keepHalfMove('GOWNER', kept)
    await opened()
    expect(notice()).not.toBeNull()
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull()
    expect(screen.getByRole('region', { name: 'Your money in Fixed V2' }).textContent).toContain('Your last move is not finished.')
    type('40')
    screen.getByText('Your last move is not finished. Settle it first, at the top of this page.')
    expect(button('Put in USDC').disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    expect(button('Withdraw all of it').disabled).toBe(false)
    expect(halfMoveOf('GOWNER')).toEqual(kept)
  })

  it('is looked up as the page opens: the first went through, so the rest is offered', async () => {
    keepHalfMove('GOWNER', move({ first: { validUntil: 1_800_000_000 }, error: '' }))
    mockMove.sentOutcome.mockResolvedValue('went-through')
    await opened()
    expect(mockMove.sentOutcome).toHaveBeenCalledWith({ hash: 'a'.repeat(64), validUntil: 1_800_000_000 })
    expect(notice()!.textContent).toContain('40 USDC came out of Fixed V2 and is in your spending account. It did not go into Fixed v2.1.')
    mockMove.finishMove.mockImplementation(async () => {
      forgetHalfMove('GOWNER')
      return { hash: 'e'.repeat(64), amount: 40n * USDC, invested: null }
    })
    await press('Put it into Fixed v2.1')
    expect(mockMove.finishMove).toHaveBeenCalledWith({ to: v21, amount: 40n * USDC })
    expect(notice()).toBeNull()
  })

  it('is looked up as the page opens: the first did not go through, so nothing moved', async () => {
    keepHalfMove('GOWNER', move({ first: { validUntil: null }, error: '' }))
    mockMove.sentOutcome.mockResolvedValue('did-not')
    await opened()
    expect(notice()).toBeNull()
    screen.getByText('The first transaction, out of Fixed V2, did not go through, so the move did not happen. What you have in each place is shown below.')
    screen.getByRole('button', { name: /^Move 100 USDC/ })
  })

  it('is looked up as the page opens: the second went through, so it is done', async () => {
    keepHalfMove('GOWNER', move({ sent: { hash: 'c'.repeat(64), validUntil: null } }))
    mockMove.sentOutcome.mockResolvedValue('went-through')
    await opened()
    expect(notice()).toBeNull()
    screen.getByText('The second transaction went through: 40 USDC went into Fixed v2.1. The move is finished.')
  })

  it('can be left while it is not confirmed only once the network was asked and could not say', async () => {
    keepHalfMove('GOWNER', move({ sent: { hash: 'c'.repeat(64), validUntil: null } }))
    await opened()
    expect(screen.queryByRole('button', { name: /stop asking/ })).toBeNull()
    mockMove.sentOutcome.mockResolvedValue('unknown')
    await press('Check the second transaction')
    await press(/stop asking/)
    expect(notice()).toBeNull()
    expect(halfMoveOf('GOWNER')).toBeNull()
  })

  it('whose amount could not be read is finished by the amount typed in the ticket', async () => {
    keepHalfMove('GOWNER', move({ amount: null }))
    mockMove.finishMove.mockResolvedValue({ hash: 'e'.repeat(64), amount: 40n * USDC, invested: null })
    await opened()
    type('40')
    await press('Put in 40 USDC')
    expect(mockMove.finishMove).toHaveBeenCalledWith({ to: v21, amount: null }, 40n * USDC)
    expect(mockMove.putIn).not.toHaveBeenCalled()
  })
})

describe('a spending key whose only copy is in this browser', () => {
  const said = () => screen.queryByText('The key is only in this browser.')

  it('is said before the button that puts money in, and stops nothing', async () => {
    mockOnlyHere.mockReturnValue(true)
    await opened()
    type('10')
    const go = button('Put in 10 USDC')
    expect(said()!.compareDocumentPosition(go) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(go.disabled).toBe(false)
  })

  it('is not said of a withdrawal, nor of a key that can be had again', async () => {
    mockGroup.mockResolvedValue(group(fixed(25n * USDC)))
    const first = await opened()
    expect(said()).toBeNull()
    first.unmount()
    mockOnlyHere.mockReturnValue(true)
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    expect(said()).toBeNull()
    expect(button('Withdraw all of it').disabled).toBe(false)
  })
})

// Breaks: a person reads that they can take their money out, and the button then says that they cannot.
describe('a wallet recovered from its 12 words', () => {
  const words = 'This wallet has no passkey here.'
  beforeEach(() => mockNoPasskey.mockReturnValue(true))
  afterEach(() => mockNoPasskey.mockReturnValue(false))

  it.each([true, false])('reads before the button that it cannot take money out yet (open: %s)', async (open) => {
    mockLine.open = open
    mockGroup.mockResolvedValue(group(fixed(25n * USDC), frozen(40n * USDC)))
    const { container } = await opened()
    if (open) {
      type('10')
      screen.getByText(words, { selector: '[role=alert]' })
      expect(button('Put in USDC').disabled).toBe(true)
      fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    }
    expect(screen.getAllByText(words)).toHaveLength(2)
    expect(button('Withdraw all of it').disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /move/i })).toBeNull()
    expect(container.textContent).not.toMatch(/You can (still take|withdraw)/)
  })

  it('reads it with nothing in the pool, too', async () => {
    mockLine.open = false
    const { container } = await opened()
    expect(container.textContent).toContain(words)
    expect(container.textContent).not.toMatch(/still take it out/)
  })
})

it('says no testnet words, whatever is on it', async () => {
  mockGroup.mockResolvedValue(group(fixed(25n * USDC), frozen(40n * USDC)))
  for (const open of [true, false]) {
    mockLine.open = open
    const { container, unmount } = await opened()
    // Closed, it offers testnet, in one place. Nothing else says a word of it.
    const offer = container.querySelector('.veil-to-testnet')
    expect(offer === null).toBe(open)
    offer?.remove()
    expect(container.textContent).not.toMatch(/test|DeFindex|Spectra|vault/i)
    unmount()
  }
})
