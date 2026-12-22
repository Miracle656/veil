/**
 * Earn on mainnet (app/earn) follows Yield: the same switch, limits, pool and
 * checks. What a person has is always shown and paid out, a pool that did not
 * answer is named, and a transaction the network did not confirm is never
 * called failed. lib/blend.ts is the real one, over a stand-in for Blend's SDK.
 * The browser is one that never saw Yield's ?try=mainnet link.
 */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, within } from '@testing-library/react'

const mockDown = new Set<string>()
const mockAt: { status: number; mine: Record<string, bigint>; free: bigint } = { status: 0, mine: {}, free: 0n }
jest.mock('@blend-capital/blend-sdk', () => {
  const { MAINNET_USDC: usdc, MAINNET_XLM_CONTRACT: xlm, LARGE_LENDER_V21: lender, BLEND_FIXED_V21: v21 } = jest.requireActual('../../lib/yield/mainnet')
  const load = async (_network: unknown, id: string) => {
    if (mockDown.has(id)) throw new Error('no answer')
    const supplied = 137_200_000_000_000n
    const reserve = (assetId: string, estSupplyApy: number) => ({
      assetId,
      config: { index: 0 },
      estSupplyApy,
      totalSupplyFloat: () => 13_720_000,
      totalSupply: () => supplied,
      totalLiabilities: () => supplied - mockAt.free,
      getUtilizationFloat: () => 0.8618,
    })
    // The older pool and XLM paying more must not draw money into either.
    const reserves = new Map([[xlm, reserve(xlm, 0.3)], [usdc.contract, reserve(usdc.contract, id === v21.id ? 0.0511 : 0.2)]])
    return {
      id,
      metadata: { name: 'Fixed', status: id === v21.id ? mockAt.status : 3, reserveList: [xlm, usdc.contract] },
      reserves,
      loadUser: async (who: string) => {
        const has = (of: { assetId: string }) => (of.assetId !== usdc.contract ? 0n : who === lender ? (supplied * 9314n) / 10_000n : (mockAt.mine[id] ?? 0n))
        return { getSupplyBTokens: has, getSupply: has, getCollateral: () => 0n }
      },
    }
  }
  return { PoolV1: { load }, PoolV2: { load }, PoolContractV1: class {}, PoolContractV2: class {}, RequestType: { Supply: 0, Withdraw: 1 } }
})
jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
/** The page's own address, after the "?". The same object on every render, as Next's is. */
const mockAddress = { params: new URLSearchParams('') }
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router, useSearchParams: () => mockAddress.params }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
// What a pool's contract holds is read over the network: not read here, so its totals decide.
jest.mock('../../lib/yield/units', () => ({ ...jest.requireActual('../../lib/yield/units'), tokenBalance: async () => null }))
const mockMove = { putIn: jest.fn(), takeOutAll: jest.fn(), readFee: jest.fn() }
jest.mock('../../lib/yield/move', () => ({
  putIn: (...args: unknown[]) => mockMove.putIn(...args),
  takeOutAll: (...args: unknown[]) => mockMove.takeOutAll(...args),
  readFee: (...args: unknown[]) => mockMove.readFee(...args),
}))

/** Stands in for the line in lib/yield/openToAll.ts. Open to everyone, unless a test closes it. */
const mockLine = { open: true }
jest.mock('../../lib/yield/openToAll', () => ({
  get MAINNET_OPEN_TO_ALL() {
    return mockLine.open
  },
}))

import { Keypair } from '@stellar/stellar-sdk'
import EarnPage from '../../app/earn/page'
import { PasskeyCeremonyError } from '../../lib/passkeyOutcome'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import { walletLocal, walletSession } from '../../lib/walletStorage'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC } from '../../lib/yield/mainnet'
import { rememberTry } from '../../lib/yield/open'
import { keepHalfMove } from '../../lib/yield/unfinished'

const USDC = 10_000_000n
const CLOSED = 'New deposits are closed for now.'
let me: string
let account: object
const place = (pool: { id: string }) => ({ kind: 'pool', id: pool.id, asset: MAINNET_USDC.contract })

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  mockDown.clear()
  mockAddress.params = new URLSearchParams('')
  Object.assign(mockAt, { status: 0, mine: { [BLEND_FIXED_V2.id]: 40n * USDC }, free: 1_895_635n * USDC })
  localStorage.clear()
  sessionStorage.clear()
  const key = Keypair.random()
  me = key.publicKey()
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  walletSession.setItem('veil_signer_secret', key.secret())
  account = {
    subentry_count: 1,
    balances: [
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: MAINNET_USDC.issuer, balance: '250.0' },
      { asset_type: 'native', balance: '5.0' },
    ],
  }
  globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => account })) as unknown as typeof fetch
  mockMove.putIn.mockResolvedValue({ hash: 'a'.repeat(64), amount: 5n * USDC, invested: null })
  mockMove.takeOutAll.mockResolvedValue({ hash: 'a'.repeat(64), amount: 40n * USDC })
  mockMove.readFee.mockResolvedValue(625_602n)
  mockLine.open = true
})
afterEach(() => jest.restoreAllMocks())

const opened = async () => {
  const view = render(<EarnPage />)
  await screen.findByRole('region', { name: 'Fixed v2.1 pool' })
  return view
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const press = (name: string) => act(async () => { fireEvent.click(button(name)) })
const page = () => document.querySelector('main')!.textContent!
const depositing = async (amount: string) => {
  await press('Deposit USDC in the Fixed v2.1 pool')
  fireEvent.change(screen.getByLabelText('Amount to deposit'), { target: { value: amount } })
}

describe('closed to the public', () => {
  beforeEach(() => {
    mockLine.open = false
  })

  it('opens in a browser that asked to try Yield, as Yield does', async () => {
    rememberTry('?try=mainnet')
    await opened()
    button('Deposit USDC in the Fixed v2.1 pool')
    expect(page()).not.toContain(CLOSED)
  })

  it('takes no deposit, says so, and still pays out what is there', async () => {
    await opened()
    expect(screen.queryByRole('button', { name: /^Deposit/ })).toBeNull()
    expect(document.querySelector('.vw-earn-best')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Fixed v2.1 pool' })).getByText(CLOSED)).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Your deposits' }).textContent).toContain(`Fixed V2 is an older pool. It pays 20.00% a year on USDC now. ${CLOSED} You can take yours out here.`)
    await press('Withdraw')
    await press('Withdraw all')
    expect(mockMove.takeOutAll).toHaveBeenCalledWith(place(BLEND_FIXED_V2))
    screen.getByText('Withdrawal complete')
  })
})

describe('putting in', () => {
  it('offers USDC into Fixed v2.1 only, names its rate as the best, and sends through Yield’s own checks', async () => {
    await opened()
    expect(screen.getAllByRole('button', { name: /^Deposit/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Deposit USDC in the Fixed v2.1 pool'])
    expect(document.querySelector('.vw-earn-best')!.textContent).toContain('5.11%')
    await depositing('5')
    await press('Deposit')
    expect(mockMove.putIn).toHaveBeenCalledWith(place(BLEND_FIXED_V21), 5n * USDC)
    screen.getByText('Deposit complete')
  })

  it('says what can happen to the money, and what it costs, before the button', async () => {
    await opened()
    await depositing('5')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 700)) })
    const words = page()
    for (const said of [
      'another team’s contracts',
      'it can be lost',
      '86% of the pool is lent out, and 1.9 million USDC is free to take out now.',
      'One lender holds 93% of this pool. If it takes its money out, others may have to wait for borrowers to pay back.',
      '1 to 100 USDC at a time',
      'Network fee: up to 0.0626 XLM. You need 0.1252 XLM free: the fee now, and one to take it out again.',
    ]) {
      expect(words).toContain(said)
      expect(words.indexOf(said)).toBeLessThan(words.lastIndexOf('Deposit'))
    }
  })

  it.each([['0.5'], ['100.0000001'], ['250']])('holds a deposit to 1 to 100 USDC: not %s', async (amount) => {
    await opened()
    await depositing(amount)
    screen.getByText('A deposit is 1 to 100 USDC while Yield is new.')
    expect(button('Deposit').disabled).toBe(true)
    fireEvent.click(button('Max'))
    expect((screen.getByLabelText('Amount to deposit') as HTMLInputElement).value).toBe('100')
    expect(button('Deposit').disabled).toBe(false)
  })

  it('stops without the XLM for it', async () => {
    account = { ...account, balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: MAINNET_USDC.issuer, balance: '50.0' }, { asset_type: 'native', balance: '1.5' }] }
    await opened()
    await depositing('5')
    expect(button('Deposit').disabled).toBe(true)
    expect(page()).toContain('Your spending account has 0.')
  })

  it.each([2, 3, 4, 6])('refuses a pool with status %i in Yield’s words', async (status) => {
    mockAt.status = status
    await opened()
    expect(button('Deposit USDC in the Fixed v2.1 pool').disabled).toBe(true)
    expect(page()).not.toContain('You can still deposit')
    if (status < 4) screen.getByText(/Veil puts nothing into it for now/)
    expect(document.querySelector('.vw-earn-best')).toBeNull()
  })

  it('waits for a move into the same pool to be finished on Yield', async () => {
    keepHalfMove(me, { fromName: 'Fixed V2', to: { ...place(BLEND_FIXED_V21), kind: 'pool' }, toName: 'Fixed v2.1', amount: 40n * USDC, withdrawHash: 'a'.repeat(64), first: null, error: '', sent: null })
    await opened()
    await depositing('5')
    screen.getByText(/Your last move on Yield is not finished/)
    expect(screen.getByRole('link', { name: 'Open Yield' }).getAttribute('href')).toBe('/yield')
    expect(button('Deposit').disabled).toBe(true)
  })
})

describe('taking out', () => {
  it('takes what the pool has free when that is less, says what stays, and can be tried when nothing looks free', async () => {
    mockAt.mine = { [BLEND_FIXED_V21.id]: 40n * USDC }
    mockAt.free = 10n * USDC
    mockMove.takeOutAll.mockResolvedValue({ hash: 'a'.repeat(64), amount: 86_000_000n, left: 314_000_000n })
    const first = await opened()
    expect(screen.queryByText(/is an older pool/)).toBeNull()
    await press('Withdraw')
    screen.getByText(/so 8\.6.* of this can come out now/)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Withdraw 8/ })) })
    screen.getByText('31.4 USDC stays in Fixed v2.1, earning, because the pool had no more free. Take it out as borrowers repay.')
    first.unmount()
    mockAt.free = 0n
    await opened()
    await press('Withdraw')
    expect(button('Try to withdraw').disabled).toBe(false)
  })

  it('says the transaction that lets the account hold USDC, and what it locks, before the button', async () => {
    account = { subentry_count: 0, balances: [{ asset_type: 'native', balance: '5.0' }] }
    await opened()
    await press('Withdraw')
    expect(page()).toContain('the first lets your spending account hold USDC, which locks 0.5 XLM')
    expect(page()).toContain('Network fee: about 0.14 XLM')
    expect(button('Withdraw all').disabled).toBe(false)
  })
})

describe('a pool that did not answer', () => {
  it('is named, with what is there not known, and read again when asked', async () => {
    mockDown.add(BLEND_FIXED_V2.id)
    await opened()
    const said = screen.getByRole('alert')
    expect(said.textContent).toContain('Fixed V2 could not be read')
    expect(screen.queryByRole('region', { name: 'Your deposits' })).toBeNull()
    mockDown.clear()
    await press('Try again')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('region', { name: 'Your deposits' }).textContent).toContain('40 USDC')
  })

  it('names both when neither did', async () => {
    mockDown.add(BLEND_FIXED_V2.id).add(BLEND_FIXED_V21.id)
    render(<EarnPage />)
    expect((await screen.findByRole('alert')).textContent).toContain('Fixed v2.1 and Fixed V2 could not be read')
  })
})

describe('a transaction the network did not confirm', () => {
  it.each([['deposit'], ['withdrawal']])('is not called failed when it is a %s: it is linked, and not offered again', async (which) => {
    const late = new UnconfirmedTransactionError('Transaction timed out - check status manually', 'ab'.repeat(32), 1)
    mockMove.putIn.mockRejectedValue(late)
    mockMove.takeOutAll.mockRejectedValue(late)
    await opened()
    if (which === 'deposit') {
      await depositing('5')
      await press('Deposit')
    } else {
      await press('Withdraw')
      await press('Withdraw all')
    }
    screen.getByText('Not confirmed yet')
    screen.getByText(/it may still have gone through/)
    expect(page()).not.toContain('Transaction failed')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.getByRole('link', { name: /See the transaction/ }).getAttribute('href')).toBe(`https://stellar.expert/explorer/public/tx/${'ab'.repeat(32)}`)
    await press('Back to Earn')
    screen.getByRole('region', { name: 'Fixed v2.1 pool' })
  })
})

describe('opened from the assistant’s link, with an amount in it', () => {
  const form = () => screen.queryByLabelText('Amount to deposit') as HTMLInputElement | null
  /** The pools are read again after each transaction, which takes a moment. */
  const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
  beforeEach(() => {
    mockAddress.params = new URLSearchParams({ asset: 'USDC', issuer: MAINNET_USDC.issuer, amount: '5' })
    window.history.replaceState(null, '', `/earn?${mockAddress.params}`)
  })

  // Breaks: the form comes back filled in, as if nothing had been sent, and a second press puts the money in twice.
  it.each([
    ['went through', 'Deposit complete', () => {}],
    ['was not confirmed', 'Not confirmed yet', () => mockMove.putIn.mockRejectedValue(new UnconfirmedTransactionError('Transaction timed out - check status manually', 'ab'.repeat(32), 1))],
  ])('fills the form in once, and leaves the answer standing when the deposit %s', async (_case, says, arrange) => {
    arrange()
    render(<EarnPage />)
    await screen.findByLabelText('Amount to deposit')
    expect(form()!.value).toBe('5')
    await press('Deposit')
    await settled()
    screen.getByText(says)
    expect(form()).toBeNull()
    await press('Back to Earn')
    await settled()
    expect(form()).toBeNull()
    expect(mockMove.putIn).toHaveBeenCalledTimes(1)
    // Nor does loading the page again bring it back.
    expect(window.location.pathname + window.location.search).toBe('/earn')
  })

  it.each([
    ['the passkey prompt was closed', () => new PasskeyCeremonyError('cancelled', 'Passkey cancelled. Nothing was sent.')],
    ['it was refused before it was sent', () => new Error('Could not read your spending account just now. Nothing was sent.')],
  ])('keeps the link in the address when %s', async (_case, why) => {
    let whileSending: string | undefined
    mockMove.putIn.mockImplementation(async () => { whileSending = window.location.search; throw why() })
    render(<EarnPage />)
    await screen.findByLabelText('Amount to deposit')
    await press('Deposit')
    expect(whileSending).toBe('')
    expect(window.location.search).toBe(`?${mockAddress.params}`)
  })

  it('leaves the answer standing after a withdrawal too', async () => {
    render(<EarnPage />)
    await screen.findByLabelText('Amount to deposit')
    await press('Cancel')
    await press('Withdraw')
    await press('Withdraw all')
    await settled()
    screen.getByText('Withdrawal complete')
    expect(form()).toBeNull()
  })
})

it('says before a deposit that the spending key is only in this browser, when it is, and never for a withdrawal', async () => {
  const words = 'The key to your spending account is kept only in this browser.'
  const first = await opened()
  await depositing('5')
  expect(page()).not.toContain(words)
  first.unmount()

  // A random key: kept in localStorage, and not one the passkey's id makes.
  walletLocal.setItem('invisible_wallet_key_id', 'QUJDRA')
  walletLocal.setItem('veil_signer_secret', walletSession.getItem('veil_signer_secret')!)
  await opened()
  await depositing('5')
  expect(page()).toContain(words)
  expect(button('Deposit').disabled).toBe(false)
  await press('Cancel')
  await press('Withdraw')
  expect(page()).not.toContain(words)
  expect(button('Withdraw all').disabled).toBe(false)
})

// Breaks: a person presses the button to take their money out, and only then reads that this wallet cannot.
it('says before the buttons that a wallet recovered from its 12 words cannot use them yet', async () => {
  const words = 'This wallet was recovered from its 12 words and has no passkey here, so it cannot put money in or take it out yet.'
  walletLocal.setItem('invisible_wallet_key_id', 'recovery')
  await opened()
  await depositing('5')
  expect(page()).toContain(words)
  expect(button('Deposit').disabled).toBe(true)
  await press('Cancel')
  await press('Withdraw')
  expect(page()).toContain(words)
  expect(button('Withdraw all').disabled).toBe(true)
})

it('sends a device with no spending key to Home, and does not say that something failed', async () => {
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  render(<EarnPage />)
  await screen.findByText('This device does not have your spending key')
  expect(page()).not.toMatch(/did not go through|failed/)
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  await press('Go to Home')
  expect(jest.requireMock('next/navigation').useRouter().push).toHaveBeenCalledWith('/dashboard')
})

it('does not call a transaction failed that was never made', async () => {
  mockMove.putIn.mockRejectedValue(new Error('Could not read your spending account just now. Nothing was sent. Try again in a moment.'))
  await opened()
  await depositing('5')
  await press('Deposit')
  screen.getByText('It did not go through')
  expect(page()).not.toContain('Transaction failed')
})

it('links Blend’s own pages about lending there and its risks', async () => {
  await opened()
  expect(screen.getAllByRole('link', { name: /Blend/ }).map((a) => a.getAttribute('href'))).toEqual([
    'https://docs.blend.capital/users/lending-borrowing/lending',
    'https://docs.blend.capital/users/general-faq#are-there-risks-when-using-blend',
  ])
})
