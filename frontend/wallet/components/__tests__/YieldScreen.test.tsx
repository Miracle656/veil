/** The yield screen (app/yield), with stand-ins for the network, the places and the passkey. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

// The SDK ships as ES modules, which this test runner does not load; the
const mockDear = jest.fn(async () => false)
jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: () => mockDear() }))
// numbers are the pool contract's own (`RequestType` in pool/src/pool/actions.rs).
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {},
  PoolV2: {},
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 0, Withdraw: 1 },
}))
// The wallet's network, which a test can turn to mainnet.
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  const chosen: { name: 'testnet' | 'mainnet' } = { name: 'testnet' }
  return { ...real, chosen, getNetwork: () => real.NETWORKS[chosen.name], getNetworkName: () => chosen.name }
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
const mockLabels = jest.fn()
jest.mock('../../lib/yield/labels', () => ({ readVenueLabels: (place: { id: string }) => mockLabels(place.id) }))
const mockFunds = jest.fn()
jest.mock('../../lib/yield/spending', () => ({ readSpendingFunds: (account: string) => mockFunds(account) }))
const mockMove = { putIn: jest.fn(), takeOutAll: jest.fn(), moveAll: jest.fn(), finishMove: jest.fn(), sentOutcome: jest.fn() }
jest.mock('../../lib/yield/move', () => ({
  putIn: (...args: unknown[]) => mockMove.putIn(...args),
  takeOutAll: (...args: unknown[]) => mockMove.takeOutAll(...args),
  moveAll: (...args: unknown[]) => mockMove.moveAll(...args),
  finishMove: (...args: unknown[]) => mockMove.finishMove(...args),
  sentOutcome: (...args: unknown[]) => mockMove.sentOutcome(...args),
}))
const mockBuy = jest.fn()
jest.mock('../../lib/yield/testUsdc', () => ({
  ...jest.requireActual('../../lib/yield/testUsdc'),
  getBlendTestUsdc: (...args: unknown[]) => mockBuy(...args),
  quoteTestUsdc: async () => 219_686_332n,
}))
const mockSpending = jest.fn((): string | null => 'GOWNER')
const mockNoPasskey = jest.fn(() => false)
jest.mock('../../lib/feePayer', () => ({
  peekFeePayerAddress: () => mockSpending(),
  hasNoPasskeyHere: () => mockNoPasskey(),
  NO_PASSKEY_HERE: 'This wallet has no passkey here.',
}))

import YieldPage from '../../app/yield/page'
import { SPECTRA_CONTRACTS_PAGE } from '../yield/PlaceList'
import { forgetHalfMove, keepHalfMove } from '../../lib/yield/unfinished'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import type { PlaceLabel } from '../../lib/yield/labels'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, DEFINDEX_USDC_VAULT_TESTNET } from '../../lib/yield/testnet'
import { SPECTRA_GREYED, type YieldGroup, type YieldVenue } from '../../lib/yield/venues'
import { walletSession } from '../../lib/walletStorage'

const chosenNetwork = (jest.requireMock('../../lib/network') as { chosen: { name: 'testnet' | 'mainnet' } }).chosen

const USDC = 10_000_000n
const [testnetV2, testnetV21] = BLEND_LENDING_POOLS_TESTNET
const ASSET = BLEND_TEST_USDC.contract
const txLink = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`

/** A pool as lib/yield/venues.ts reads it, with `held` of the spending account's money in it. */
function pool(listed: { id: string; name: string; takeOutOnly?: boolean }, rate: number, held = 0n, free = 27_633n * USDC): YieldVenue {
  return {
    kind: 'pool',
    id: listed.id,
    asset: ASSET,
    name: listed.name,
    figures: { rate, size: 179_356n * USDC, free, lentOut: 0.8459, held },
    unread: null,
    status: 1,
    vault: null,
    ...(listed.takeOutOnly ? { takeOutOnly: true } : {}),
  }
}
/** DeFindex's vault, with all of its money idle unless the test says otherwise. */
function vault(rate: number, held = 0n, free = 4_648n * USDC): YieldVenue {
  return {
    kind: 'vault',
    id: DEFINDEX_USDC_VAULT_TESTNET.id,
    asset: ASSET,
    name: DEFINDEX_USDC_VAULT_TESTNET.name,
    figures: { rate, size: 4_648n * USDC, free, lentOut: 0, held },
    unread: null,
    status: null,
    vault: null,
  }
}
/** The same vault, with its one strategy lending in `pool`, as lib/yield/venues.ts looks through it. */
function vaultLendingIn(poolId: string): YieldVenue {
  const strategy = 'CALLOM5I7XLQPPOPQMYAHUWW4N7O3JKT42KQ4ASEEVBXDJQNJOALFSUY'
  const allocation = { strategy, amount: 0n, paused: false }
  return {
    ...vault(0),
    vault: {
      funds: { asset: ASSET, idle: 4_648n * USDC, invested: 0n, total: 4_648n * USDC, strategies: [allocation] },
      fees: { vaultFeeBps: 100, protocolShareBps: 2000 },
      strategies: [
        { allocation, target: { strategy, asset: ASSET, pool: poolId, reserveIndex: 3, keeper: null, wasmHash: null }, rate: 0.182, free: USDC },
      ],
      shares: 0n,
    },
  }
}
/** A pool that did not answer. */
function unreadPool(listed: { id: string; name: string; takeOutOnly?: boolean }, why: string): YieldVenue {
  return {
    kind: 'pool',
    id: listed.id,
    asset: ASSET,
    name: listed.name,
    figures: null,
    unread: why,
    status: null,
    vault: null,
    ...(listed.takeOutOnly ? { takeOutOnly: true } : {}),
  }
}
const group = (...venues: YieldVenue[]): YieldGroup => ({
  label: BLEND_TEST_USDC.label,
  asset: ASSET,
  decimals: BLEND_TEST_USDC.decimals,
  venues,
  greyed: [SPECTRA_GREYED],
  readAt: Date.UTC(2026, 11, 18, 10, 0),
})
/** One label on a place, with the read behind it. */
const lentOut = (place: string): PlaceLabel => ({
  id: 'lent-out',
  title: '84.59% lent out',
  text: 'Of what is in it, 84.59% is lent to its borrowers.',
  reads: [
    {
      command: `stellar contract invoke --network testnet --id ${place} -- get_reserve --asset ${ASSET}`,
      returned: '{"b_supply":"1660851811417"}',
      at: Date.UTC(2026, 11, 18, 10, 1),
    },
  ],
  working: null,
  links: [],
  unread: false,
})

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})

/** A move that stops as `result` says, and is kept on this device as lib/yield/move.ts keeps it. */
const stopsAs = (result: { withdrawHash: string; error: string; unfinished: { to: Parameters<typeof keepHalfMove>[1]['to']; amount: bigint }; sent: { hash: string; validUntil: number | null } | null }) =>
  mockMove.moveAll.mockImplementation(async () => {
    const { withdrawHash, error, unfinished, sent } = result
    keepHalfMove('GOWNER', { fromName: 'TestnetV2', to: unfinished.to, toName: 'Testnet v2.1', amount: unfinished.amount, withdrawHash, first: null, error, sent })
    return { status: 'deposit-failed', ...result }
  })

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  chosenNetwork.name = 'testnet'
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  mockSpending.mockReturnValue('GOWNER')
  mockGroup.mockResolvedValue(group(pool(testnetV21, 0.1836), vault(0)))
  mockLabels.mockImplementation(async (place: string) => [lentOut(place)])
  mockFunds.mockResolvedValue({ canHold: true, usdc: 50n * USDC, xlm: 9_000n * USDC })
})

const places = () => screen.getByRole('list', { name: 'Places, by estimated rate' })
const namesInOrder = () => within(places()).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
const opened = async () => {
  render(<YieldPage />)
  await screen.findByRole('heading', { name: 'Testnet v2.1', level: 3 })
}
/** The places offered under a heading of the ticket, in order. */
const offered = (title: string) =>
  within(screen.getByRole('radiogroup', { name: title }))
    .getAllByRole('radio')
    .map((radio) => (radio as HTMLInputElement).closest('label')?.querySelector('strong')?.textContent)
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement

// Breaks: a wallet with no passkey is offered buttons that can only refuse, and reads that after pressing one.
it('says before the buttons that a wallet recovered from its 12 words cannot use them yet', async () => {
  mockNoPasskey.mockReturnValue(true)
  mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 40n * USDC), pool(testnetV21, 0.1836)))
  await opened()
  screen.getByText('This wallet has no passkey here.')
  fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
  screen.getByText('This wallet has no passkey here.')
  expect(button(/^Withdraw/).disabled).toBe(true)
  mockNoPasskey.mockReturnValue(false)
})

describe('the yield screen', () => {
  it('lists the places by estimated rate, highest first, with Spectra greyed at the foot', async () => {
    mockGroup.mockResolvedValue(group(vault(0), pool(testnetV21, 0.1836)))
    await opened()
    expect(namesInOrder()).toEqual(['Testnet v2.1', 'DeFindex USDC vault', 'Spectra'])
    within(places()).getByText('18.36%')
    within(places()).getByText('Mainnet only')
    within(places()).getByText(SPECTRA_GREYED.note)
    // Read for the spending account, so each place shows the money in it.
    expect(mockGroup).toHaveBeenCalledWith('GOWNER')
  })

  // Breaks: TestnetV2 can be chosen to put money into, or stands there greyed with no reason.
  it('shows TestnetV2 to someone with money in it as an older pool, to take out of and move from, never to put into', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.21, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    await opened()
    expect(namesInOrder()).toEqual(['TestnetV2', 'Testnet v2.1', 'DeFindex USDC vault', 'Spectra'])
    const older = within(places()).getByRole('heading', { name: 'TestnetV2', level: 3 }).closest('li')!
    within(older).getByText('An older Blend lending pool')
    // It pays more just then, and is still not the place chosen, nor one to choose.
    expect(offered('Put it into')).toEqual(['Testnet v2.1', 'DeFindex USDC vault'])
    button('Put into Testnet v2.1')
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    expect(offered('From')).toEqual(['TestnetV2'])
    expect(offered('To')).toEqual(['Testnet v2.1', 'DeFindex USDC vault'])
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    expect(offered('From')).toEqual(['TestnetV2'])
    expect(button('Withdraw all from TestnetV2').disabled).toBe(false)
  })

  it('offers no move into TestnetV2 for money in another place, though it has some there too', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.21, 5n * USDC), pool(testnetV21, 0.1836, 20n * USDC), vault(0)))
    await opened()
    expect(screen.queryByText(/points more than/)).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'From' })).getByRole('radio', { name: /^Testnet v2\.1/ }))
    expect(offered('To')).toEqual(['DeFindex USDC vault'])
  })

  // Breaks: the page puts nothing into the older pool, while a place beside it lends there and does not say so.
  it('says when the vault’s strategy lends in the older pool, and nothing of it when it lends elsewhere', async () => {
    const note = 'Its strategy lends in TestnetV2, an older Blend pool this page puts nothing into itself.'
    mockGroup.mockResolvedValue(group(pool(testnetV21, 0.1836), vaultLendingIn(testnetV2.id)))
    await opened()
    within(within(places()).getByRole('heading', { name: 'DeFindex USDC vault', level: 3 }).closest('li')!).getByText(note)
    cleanup()
    mockGroup.mockResolvedValue(group(pool(testnetV21, 0.1836), vaultLendingIn(testnetV21.id)))
    await opened()
    expect(screen.queryByText(note)).toBeNull()
  })

  // Breaks: a person's own test account pays 150 XLM for one call, and nothing says why.
  it('says why its fees are high, only while storage on testnet is dear', async () => {
    await opened()
    await act(async () => undefined)
    expect(screen.queryByTestId('test-fees-note')).toBeNull()
    cleanup()
    mockDear.mockResolvedValueOnce(true)
    await opened()
    expect((await screen.findAllByTestId('test-fees-note')).map((note) => note.textContent)).toEqual([
      'These fees are test money. Storing data on the test network costs far more than usual at the moment.',
    ])
  })

  it('names a higher rate as a fact when another place pays a point more and the money can all come out now', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV21, 0.1836), vault(0, 20n * USDC)))
    await opened()
    const line = screen.getByText(
      'Testnet v2.1 earns an estimated 18.36% a year, 18.36 points more than DeFindex USDC vault at 0.00%. ' +
        'Moving is two transactions, approved with your passkey once.',
    )
    expect(line.textContent).not.toMatch(/\b(should|best|recommend)/i)
  })

  it('names a higher rate from exactly one point', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.1736, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    await opened()
    screen.getByText(/^Testnet v2\.1 earns an estimated 18\.36% a year, 1\.00 points more than TestnetV2 at 17\.36%\./)
  })

  it('names no higher rate when the gap is under one point', async () => {
    // 0.16 points: the gap Blend's two pools showed on 18 December.
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    await opened()
    expect(screen.queryByText(/points more than/)).toBeNull()
  })

  it('names no higher rate when the rates as shown are under one point apart, though the exact gap rounds to one', async () => {
    // 17.3351% and 18.3349% show as 17.34% and 18.33%: 0.99 points apart on the screen.
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.173351, 20n * USDC), pool(testnetV21, 0.183349), vault(0)))
    await opened()
    within(places()).getByText('17.34%')
    within(places()).getByText('18.33%')
    expect(screen.queryByText(/points more than/)).toBeNull()
  })

  it('says the line as a sentence on the page, not as a second block of colour', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV21, 0.1836), vault(0, 20n * USDC)))
    await opened()
    const line = screen.getByText(/points more than DeFindex USDC vault/)
    expect(line.className).toBe('veil-yield-better')
  })

  it('names no higher rate when the place the money is in cannot pay all of it out now, and says why a move would fail', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV21, 0.1836), vault(0, 20n * USDC, 10n * USDC)))
    await opened()
    expect(screen.queryByText(/points more than/)).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    screen.getByText(
      'DeFindex USDC vault has 10.00 free to pay out now, less than your 20.00. A move takes all of it out, so it would fail now.',
    )
    expect(button('Move 20.00 to Testnet v2.1').disabled).toBe(true)
  })

  it('shows a place it could not read as unread, after those it read, and takes no deposit into it', async () => {
    mockGroup.mockResolvedValue(group(unreadPool(testnetV21, 'Blend’s Testnet v2.1 pool did not answer.'), vault(0)))
    // Its labels say so too, as lib/yield/labels.ts words a read that gave no answer.
    mockLabels.mockImplementation(async (place: string) =>
      place === testnetV21.id
        ? [{ ...lentOut(place), title: 'Lent out: not read', text: 'Could not read the pool just now.', reads: [], unread: true }]
        : [lentOut(place)],
    )
    await opened()
    expect(namesInOrder()).toEqual(['DeFindex USDC vault', 'Testnet v2.1', 'Spectra'])
    const unread = within(places()).getByRole('heading', { name: 'Testnet v2.1', level: 3 }).closest('li')!
    within(unread).getByText('Blend’s Testnet v2.1 pool did not answer.')
    within(unread).getByText('Not read')
    // No rate and no figures: unread is never shown as 0.
    expect(unread.textContent).not.toMatch(/%|0\.00/)
    // Never offered as a place to put money; the highest rate read is chosen instead.
    const unreadChoice = screen.getByRole('radio', { name: /^Testnet v2\.1/ }) as HTMLInputElement
    const readChoice = screen.getByRole('radio', { name: /^DeFindex USDC vault/ }) as HTMLInputElement
    expect(unreadChoice.disabled).toBe(true)
    expect(readChoice.disabled).toBe(false)
    expect(readChoice.checked).toBe(true)
  })

  it('opens how Veil knows a label: the read, what it returned, and when', async () => {
    await opened()
    const labels = await screen.findByRole('list', { name: 'Labels on Testnet v2.1' })
    fireEvent.click(within(labels).getByRole('button', { name: '84.59% lent out' }))
    const dialog = screen.getByRole('dialog', { name: '84.59% lent out' })
    within(dialog).getByRole('heading', { name: 'How we know' })
    within(dialog).getByText(`stellar contract invoke --network testnet --id ${testnetV21.id} -- get_reserve --asset ${ASSET}`)
    within(dialog).getByText('{"b_supply":"1660851811417"}')
    within(dialog).getByText('18 December 2026, 10:01 UTC')
  })

  it('puts money into the place chosen, and sends nothing when the passkey is cancelled', async () => {
    mockMove.putIn.mockRejectedValue(Object.assign(new Error('The operation was cancelled.'), { name: 'NotAllowedError' }))
    await opened()
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } })
    await act(async () => {
      fireEvent.click(button('Put into Testnet v2.1'))
    })
    expect(mockMove.putIn).toHaveBeenCalledWith(expect.objectContaining({ kind: 'pool', id: testnetV21.id, asset: ASSET }), 5n * USDC)
    expect((await screen.findByRole('status')).textContent).toContain('Cancelled. Nothing was sent.')
  })

  // Breaks: right after money went in, the form says in red that the account holds too little for the same amount again.
  it('has an empty amount again after money went in', async () => {
    mockMove.putIn.mockResolvedValue({ hash: 'c'.repeat(64), amount: 5n * USDC, invested: null })
    await opened()
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } })
    await act(async () => { fireEvent.click(button('Put into Testnet v2.1')) })
    expect((await screen.findByRole('status')).textContent).toContain('Put 5 USDC (Blend test) into Testnet v2.1.')
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('')
  })

  it('moves all of it in two transactions, and links both', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    mockMove.moveAll.mockResolvedValue({
      status: 'moved',
      amount: 20n * USDC + 123n,
      withdrawHash: 'c'.repeat(64),
      depositHash: 'd'.repeat(64),
      invested: null,
    })
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    screen.getByText(
      'Two transactions: all of it out of TestnetV2 into your spending account, then into Testnet v2.1. ' +
        'Your passkey approves once, before the first.',
    )
    await act(async () => {
      fireEvent.click(button('Move 20.00 to Testnet v2.1'))
    })
    expect(mockMove.moveAll).toHaveBeenCalledWith(
      expect.objectContaining({ id: testnetV2.id }),
      expect.objectContaining({ id: testnetV21.id }),
    )
    const said = await screen.findByRole('status')
    expect(said.textContent).toContain('Moved 20.0000123 USDC (Blend test) from TestnetV2 to Testnet v2.1, in two transactions.')
    expect(within(said).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      txLink('c'.repeat(64)),
      txLink('d'.repeat(64)),
    ])
  })

  it('says where the money is when a move stops halfway, keeps saying it, and finishes it', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    const to = { kind: 'pool' as const, id: testnetV21.id, asset: ASSET }
    stopsAs({
      withdrawHash: 'a'.repeat(64),
      error: 'The pool did not answer.',
      unfinished: { to, amount: 20n * USDC },
      sent: null,
    })
    mockMove.finishMove.mockImplementation(async () => {
      forgetHalfMove('GOWNER')
      return { hash: 'b'.repeat(64), amount: 20n * USDC, invested: null }
    })

    const first = render(<YieldPage />)
    await screen.findByRole('heading', { name: 'TestnetV2', level: 3 })
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    await act(async () => {
      fireEvent.click(button('Move 20.00 to Testnet v2.1'))
    })
    const half = await screen.findByRole('region', { name: 'A move stopped halfway' })
    expect(half.textContent).toContain(
      '20 USDC (Blend test) came out of TestnetV2 and is in your spending account. It did not go into Testnet v2.1.',
    )
    expect(half.textContent).toContain('What stopped it: The pool did not answer.')
    expect(within(half).getByRole('link', { name: /See the first transaction/ }).getAttribute('href')).toBe(txLink('a'.repeat(64)))

    // Kept on this device: the screen opened again still says it.
    first.unmount()
    render(<YieldPage />)
    const again = await screen.findByRole('region', { name: 'A move stopped halfway' })
    await act(async () => {
      fireEvent.click(within(again).getByRole('button', { name: 'Put it into Testnet v2.1' }))
    })
    expect(mockMove.finishMove).toHaveBeenCalledWith({ to, amount: 20n * USDC })
    expect((await screen.findByRole('status')).textContent).toContain('Put 20 USDC (Blend test) into Testnet v2.1. The move is finished.')
    expect(screen.queryByRole('region', { name: 'A move stopped halfway' })).toBeNull()
  })

  it('gets test USDC with test XLM after one approval, and links both transactions', async () => {
    mockFunds.mockResolvedValue({ canHold: false, usdc: 0n, xlm: 9_000n * USDC })
    mockBuy.mockResolvedValue({
      trustlineHash: 'e'.repeat(64),
      swapHash: 'f'.repeat(64),
      quoted: 219_686_332n,
      minimum: 217_489_468n,
      received: 219_686_332n,
    })
    await opened()
    // With none to put in, putting in opens on getting some.
    fireEvent.click(button('Get USDC (Blend test) first'))
    await screen.findByText('21.97 USDC (Blend test)')
    screen.getByText('21.75 USDC (Blend test)')
    screen.getByText(/^The first time, it also lets your spending account hold USDC \(Blend test\), which locks 0\.5 test XLM\./)
    await act(async () => {
      fireEvent.click(button('Get USDC (Blend test)'))
    })
    // The least shown, 21.7489468, is the least the swap may pay.
    expect(mockBuy).toHaveBeenCalledWith(10_000_000_000n, 217_489_468n)
    const said = await screen.findByRole('status')
    expect(said.textContent).toContain(
      'Swapped 1000 test XLM for 21.9686332 USDC (Blend test). Your spending account can now hold USDC (Blend test).',
    )
    expect(within(said).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      txLink('e'.repeat(64)),
      txLink('f'.repeat(64)),
    ])
    // What it was got for comes next: putting it in.
    screen.getByLabelText('Amount')
    expect(screen.queryByRole('button', { name: 'Get USDC (Blend test)' })).toBeNull()
  })

  it('asks for no swap until there is a quote to show the least it pays', async () => {
    await opened()
    fireEvent.click(button('Get more'))
    // Getting test USDC is a step of putting in, so "Put in" stays chosen.
    const choices = within(screen.getByRole('radiogroup', { name: 'What to do' })).getAllByRole('radio')
    expect(choices.map((choice) => choice.textContent)).toEqual(['Put in', 'Move', 'Withdraw'])
    expect(screen.getByRole('radio', { name: 'Put in' }).getAttribute('aria-checked')).toBe('true')
    // Before Soroswap answers, nothing is shown as the least, so nothing can be sent.
    expect(button('Get USDC (Blend test)').disabled).toBe(true)
    await screen.findByText('21.97 USDC (Blend test)')
    expect(button('Get USDC (Blend test)').disabled).toBe(false)
    fireEvent.click(button('Back to putting in'))
    screen.getByLabelText('Amount')
    expect(screen.queryByLabelText('Test XLM to swap')).toBeNull()
  })

  it('grows the plant with what is in the places, and says the estimated rate on all of it', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 30n * USDC), pool(testnetV21, 0.1836), vault(0, 10n * USDC)))
    await opened()
    const garden = screen.getByRole('group', { name: 'Yours in the places' })
    within(garden).getByText('40.00')
    // 30 at 18.20% and 10 at 0.00%: 13.65% on the 40.
    within(garden).getByText('USDC (Blend test), earning an estimated 13.65% a year.')
    expect(garden.querySelector('svg')?.getAttribute('data-stage')).toBe('2')
    // Each place with money in it says how much; the rest say nothing of it.
    expect(within(places()).getAllByText('Yours here').length).toBe(2)
  })

  it('shows a seed and says nothing is in yet when nothing is', async () => {
    await opened()
    const garden = screen.getByRole('group', { name: 'Yours in the places' })
    within(garden).getByText('0.00')
    within(garden).getByText('Nothing in yet. The plant grows with what you put in.')
    expect(garden.querySelector('svg')?.getAttribute('data-stage')).toBe('0')
  })

  it('says what it cannot know when the places could not be read, and never that nothing is yours', async () => {
    mockGroup.mockRejectedValue(new Error('The network did not answer.'))
    render(<YieldPage />)
    await screen.findByText('The places could not be read just now.')
    screen.getByText('The places could not be read just now, so none can be chosen. Read them again in a moment.')
    expect(screen.queryByText('None of these places takes deposits right now.')).toBeNull()
    screen.getByText('What you have in them could not be read.')
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    screen.getByText('The places could not be read just now, so what you have in them is not known. Read them again in a moment.')
    expect(screen.queryByText(/Nothing of yours is in/)).toBeNull()
  })

  it('says the same when every place answered that it could not be read', async () => {
    mockGroup.mockResolvedValue(
      group(
        unreadPool(testnetV2, 'Blend’s TestnetV2 pool did not answer.'),
        unreadPool(testnetV21, 'Blend’s Testnet v2.1 pool did not answer.'),
        { ...vault(0), figures: null, unread: 'Could not read what the vault holds.' },
      ),
    )
    await opened()
    screen.getByText('The places could not be read just now, so none can be chosen. Read them again in a moment.')
    expect(screen.queryByText('None of these places takes deposits right now.')).toBeNull()
    screen.getByText('What you have in them could not be read.')
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    screen.getByText('The places could not be read just now, so what you have in them is not known. Read them again in a moment.')
    expect(screen.queryByText(/Nothing of yours is in/)).toBeNull()
  })

  it('names a place it could not read when saying nothing of yours is in the others', async () => {
    mockGroup.mockResolvedValue(group(unreadPool(testnetV21, 'Blend’s Testnet v2.1 pool did not answer.'), vault(0)))
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    screen.getByText(
      'Nothing of yours is in the places read. Testnet v2.1 could not be read just now, so what you have there is not known.',
    )
    expect(screen.queryByText('Nothing of yours is in any of these places yet. Put some in first.')).toBeNull()
  })

  it('names the places it could not read when no other place read takes deposits', async () => {
    mockGroup.mockResolvedValue(
      group(
        pool(testnetV2, 0.182, 20n * USDC),
        unreadPool(testnetV21, 'Blend’s Testnet v2.1 pool did not answer.'),
        { ...vault(0), figures: null, unread: 'Could not read what the vault holds.' },
      ),
    )
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    screen.getByText('No other place read takes deposits right now. Testnet v2.1 and DeFindex USDC vault could not be read just now.')
    expect(screen.queryByText('No other place takes deposits right now.')).toBeNull()
  })

  it('names TestnetV2 among the places not read only where money of yours may be in it, not where money can go', async () => {
    mockGroup.mockResolvedValue(
      group(
        { ...vault(0), figures: null, unread: 'Could not read what the vault holds.' },
        { ...pool(testnetV21, 0.1836), status: 4 },
        unreadPool(testnetV2, 'Blend’s TestnetV2 pool did not answer.'),
      ),
    )
    await opened()
    screen.getByText('None of the places read takes deposits right now. DeFindex USDC vault could not be read just now.')
    fireEvent.click(screen.getByRole('radio', { name: 'Withdraw' }))
    screen.getByText(
      'Nothing of yours is in the places read. DeFindex USDC vault and TestnetV2 could not be read just now, so what you have there is not known.',
    )
  })

  it('says a put the network did not confirm may still have gone through, and links it', async () => {
    mockMove.putIn.mockRejectedValue(
      new UnconfirmedTransactionError('Transaction timed out - check status manually', 'e'.repeat(64), null),
    )
    await opened()
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5' } })
    await act(async () => {
      fireEvent.click(button('Put into Testnet v2.1'))
    })
    const said = (await screen.findByText(
      'The network did not confirm it, so it may still have gone through. See the transaction, or read the places again, before you try again.',
    )).closest('[role="alert"]') as HTMLElement
    expect(within(said).getByRole('link', { name: /See the transaction/ }).getAttribute('href')).toBe(txLink('e'.repeat(64)))
  })

  it('says a move whose first transaction was not confirmed may have gone through, and never that nothing moved', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    mockMove.moveAll.mockImplementation(async () => {
      const to = { kind: 'pool' as const, id: testnetV21.id, asset: ASSET }
      keepHalfMove('GOWNER', { fromName: 'TestnetV2', to, toName: 'Testnet v2.1', amount: 20n * USDC, withdrawHash: 'c'.repeat(64), first: { validUntil: null }, error: '', sent: null })
      return { status: 'withdraw-unconfirmed', error: 'Transaction timed out - check status manually', sent: { hash: 'c'.repeat(64), validUntil: null } }
    })
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    await act(async () => {
      fireEvent.click(button('Move 20.00 to Testnet v2.1'))
    })
    const said = (await screen.findByText(
      'The first transaction, out of TestnetV2, was sent, but the network did not confirm it. It may have gone through, ' +
        'or it may still. Nothing else was sent. Check it at the top of this screen before you try again.',
    )).closest('[role="alert"]') as HTMLElement
    expect(said.textContent).not.toMatch(/Nothing moved/)
    expect(within(said).getByRole('link', { name: /See the first transaction/ }).getAttribute('href')).toBe(txLink('c'.repeat(64)))
    // It is kept to look up, with nothing to finish: the money may never have left.
    const waiting = screen.getByRole('region', { name: 'A move is not confirmed yet' })
    expect(within(waiting).getAllByRole('button').map((b) => b.textContent)).toEqual(['Check the first transaction'])
  })

  it('checks a second transaction the network did not confirm before it offers to put the money in', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    const to = { kind: 'pool' as const, id: testnetV21.id, asset: ASSET }
    stopsAs({
      withdrawHash: 'a'.repeat(64),
      error: 'Transaction timed out - check status manually',
      unfinished: { to, amount: 20n * USDC },
      sent: { hash: 'b'.repeat(64), validUntil: null },
    })
    // Asked once as the screen opens again, then each time the person asks.
    mockMove.sentOutcome.mockResolvedValueOnce('unknown').mockResolvedValueOnce('unknown').mockResolvedValueOnce('did-not')

    const first = render(<YieldPage />)
    await screen.findByRole('heading', { name: 'TestnetV2', level: 3 })
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    await act(async () => {
      fireEvent.click(button('Move 20.00 to Testnet v2.1'))
    })
    const half = await screen.findByRole('region', { name: 'A move stopped halfway' })
    expect(half.textContent).toContain(
      '20 USDC (Blend test) came out of TestnetV2 into your spending account. The second transaction, into Testnet v2.1, ' +
        'was sent, but the network did not confirm it, so it may have gone in.',
    )
    expect(within(half).getByRole('link', { name: /See the second transaction/ }).getAttribute('href')).toBe(txLink('b'.repeat(64)))
    expect(within(half).queryByRole('button', { name: /Put it into/ })).toBeNull()

    // Kept on this device with the transaction to check: the screen opened again still offers only the check.
    first.unmount()
    render(<YieldPage />)
    const again = await screen.findByRole('region', { name: 'A move stopped halfway' })
    expect(within(again).queryByRole('button', { name: /Put it into/ })).toBeNull()

    await act(async () => {
      fireEvent.click(within(again).getByRole('button', { name: 'Check the second transaction' }))
    })
    expect(mockMove.sentOutcome).toHaveBeenCalledWith({ hash: 'b'.repeat(64), validUntil: null })
    await screen.findByText('The network could not say just now whether the second transaction went through. Check again in a moment.')
    expect(within(again).queryByRole('button', { name: /Put it into/ })).toBeNull()

    await act(async () => {
      fireEvent.click(within(again).getByRole('button', { name: 'Check the second transaction' }))
    })
    await screen.findByText('The second transaction did not go through, so nothing went into Testnet v2.1. You can finish the move now.')
    const now = screen.getByRole('region', { name: 'A move stopped halfway' })
    within(now).getByRole('button', { name: 'Put it into Testnet v2.1' })
    expect(mockMove.finishMove).not.toHaveBeenCalled()
  })

  it('finishes the move when the second transaction turns out to have gone through', async () => {
    mockGroup.mockResolvedValue(group(pool(testnetV2, 0.182, 20n * USDC), pool(testnetV21, 0.1836), vault(0)))
    const to = { kind: 'pool' as const, id: testnetV21.id, asset: ASSET }
    stopsAs({
      withdrawHash: 'a'.repeat(64),
      error: 'Transaction timed out - check status manually',
      unfinished: { to, amount: 20n * USDC },
      sent: { hash: 'b'.repeat(64), validUntil: null },
    })
    mockMove.sentOutcome.mockResolvedValue('went-through')
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Move' }))
    await act(async () => {
      fireEvent.click(button('Move 20.00 to Testnet v2.1'))
    })
    const half = await screen.findByRole('region', { name: 'A move stopped halfway' })
    await act(async () => {
      fireEvent.click(within(half).getByRole('button', { name: 'Check the second transaction' }))
    })
    expect((await screen.findByRole('status')).textContent).toContain(
      'The second transaction went through: 20 USDC (Blend test) went into Testnet v2.1. The move is finished.',
    )
    expect(screen.queryByRole('region', { name: 'A move stopped halfway' })).toBeNull()
    expect(mockMove.finishMove).not.toHaveBeenCalled()
  })

  it('shows where Spectra lists its router, beside the read that finds nothing on testnet', async () => {
    await opened()
    const spectra = within(places()).getByRole('list', { name: 'Labels on Spectra' })
    fireEvent.click(within(spectra).getByRole('button', { name: 'Not on testnet' }))
    const dialog = screen.getByRole('dialog', { name: 'Not on testnet' })
    expect(within(dialog).getByRole('link', { name: SPECTRA_CONTRACTS_PAGE }).getAttribute('href')).toBe(SPECTRA_CONTRACTS_PAGE)
    within(dialog).getByText(`Stellar mainnet: Router ${SPECTRA_GREYED.id}, and seven other contracts. No Stellar testnet contracts are listed.`)
    within(dialog).getByText(`error: Contract not found: ${SPECTRA_GREYED.id}`)
  })
})
