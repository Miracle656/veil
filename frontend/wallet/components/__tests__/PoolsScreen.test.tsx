/** The liquidity pools screen (app/pools), with stand-ins for the network, the wallet and the passkey. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { Keypair } from '@stellar/stellar-sdk'

jest.mock('../../lib/network', () => {
  const real = jest.requireActual('../../lib/network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))
const mockRead = jest.fn()
jest.mock('../../lib/pools/list', () => ({ ...jest.requireActual('../../lib/pools/list'), readPools: (ids: string[]) => mockRead(ids) }))
const mockAccount = jest.fn()
jest.mock('../../lib/pools/account', () => ({ ...jest.requireActual('../../lib/pools/account'), readPoolAccount: () => mockAccount() }))
const mockSend = { put: jest.fn(), out: jest.fn() }
jest.mock('../../lib/pools/send', () => ({ putIntoPool: (...a: unknown[]) => mockSend.put(...a), takeOutOfPool: (...a: unknown[]) => mockSend.out(...a) }))
const mockOwner = jest.fn()
jest.mock('../../lib/feePayer', () => ({ peekFeePayerAddress: () => mockOwner() }))

import PoolsPage from '../../app/pools/page'
import { AQUA_MAINNET_ISSUER, USDC_MAINNET_ISSUER } from '../../lib/assets'
import { poolIdOf } from '../../lib/pools/list'
import { keepSentPoolTx, sentPoolTx } from '../../lib/pools/unconfirmed'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import { walletSession } from '../../lib/walletStorage'

const ONE = 10_000_000n
const me = Keypair.random().publicKey()
const stranger = Keypair.random().publicKey()
const XLM = { code: 'XLM', issuer: null }
const USDC = { code: 'USDC', issuer: USDC_MAINNET_ISSUER }
const AQUA = { code: 'AQUA', issuer: AQUA_MAINNET_ISSUER }
const GOLD = { code: 'GOLD', issuer: stranger }
const usdcKey = `USDC:${USDC_MAINNET_ISSUER}`
type Token = { code: string; issuer: string | null }
const ok = (a: Token, b: Token, amountA: string, amountB: string) => ({
  status: 'ok',
  record: { id: poolIdOf(a, b), fee_bp: 30, total_shares: '3000.0000000', reserves: [a, b].map((t, i) => ({ asset: t.issuer ? `${t.code}:${t.issuer}` : 'native', amount: [amountA, amountB][i] })) },
})
const main = poolIdOf(XLM, USDC)
const aqua = poolIdOf(XLM, AQUA)
const gold = poolIdOf(XLM, GOLD)
const read = (over: Record<string, unknown> = {}, prices: Record<string, number | null> = {}) => ({
  answers: { [main]: ok(XLM, USDC, '90000.0000000', '10000.0000000'), [aqua]: ok(XLM, AQUA, '18000.0000000', '9000000.0000000'), ...over },
  prices: { XLM: 1 / 9, [usdcKey]: 1, [`AQUA:${AQUA_MAINNET_ISSUER}`]: 1 / 4500, ...prices },
})
const account = (over = {}) => ({ xlm: 100n * ONE, tokens: { [usdcKey]: 50n * ONE }, lines: [], shares: {}, ...over })
const show = async () => {
  await act(async () => void render(<PoolsPage />))
}
const choose = (name: RegExp) => fireEvent.click(screen.getByRole('radio', { name }))
const button = (name: RegExp | string) => screen.getByRole('button', { name }) as HTMLButtonElement

beforeEach(() => {
  jest.resetAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  mockOwner.mockReturnValue(me)
  mockRead.mockResolvedValue(read())
  mockAccount.mockResolvedValue(account())
  globalThis.fetch = jest.fn(async () => { throw new Error('offline') }) as unknown as typeof fetch
})

// Coming to the block waits a moment, which must not run into the next test.
afterEach(() => new Promise((resolve) => setTimeout(resolve, 0)))

it('lists the largest first and chooses and types nothing', async () => {
  await show()
  const rows = within(screen.getByRole('radiogroup', { name: 'Pools' })).getAllByRole('radio') as HTMLInputElement[]
  expect(rows.map((row) => row.closest('label')!.querySelector('strong')!.textContent)).toEqual(['XLM and USDC', 'XLM and AQUA'])
  expect(rows.some((row) => row.checked)).toBe(false)
  expect(screen.getByRole('heading', { name: 'Choose a pool' })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Yours' })).toBeNull()
  choose(/XLM and USDC/)
  expect((screen.getByLabelText('XLM') as HTMLInputElement).value).toBe('')
  expect(button('Put in').disabled).toBe(true)
})

it('fills either amount from the other and puts in what it shows', async () => {
  mockSend.put.mockResolvedValue('ab'.repeat(32))
  await show()
  choose(/XLM and USDC/)
  fireEvent.change(screen.getByLabelText('XLM'), { target: { value: '45' } })
  expect((screen.getByLabelText('USDC') as HTMLInputElement).value).toBe('5')
  fireEvent.change(screen.getByLabelText('USDC'), { target: { value: '2' } })
  expect((screen.getByLabelText('XLM') as HTMLInputElement).value).toBe('18')
  await act(async () => void fireEvent.click(button('Put in 18 XLM and 2 USDC')))
  expect(mockSend.put.mock.calls[0][1]).toEqual({ a: 18n * ONE, b: 2n * ONE })
  expect(screen.getByText(/Done\. Your XLM and USDC are in the pool/)).toBeTruthy()
})

it('says what is missing, and does not offer to send it', async () => {
  await show()
  choose(/XLM and USDC/)
  fireEvent.change(screen.getByLabelText('USDC'), { target: { value: '60' } })
  expect(screen.getByRole('alert').textContent).toMatch(/Not enough XLM/)
  expect(button('Put in').disabled).toBe(true)
})

it('closes putting in when the price is away from the market, and leaves taking out open', async () => {
  mockRead.mockResolvedValue(read({}, { XLM: 0.12 }))
  mockAccount.mockResolvedValue(account({ lines: [main], shares: { [main]: 3n * ONE } }))
  await show()
  fireEvent.click(button('Put in more of XLM and USDC'))
  expect(screen.getByText(/away from the market/)).toBeTruthy()
  expect(screen.queryByLabelText('XLM')).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Take out' }))
  fireEvent.click(button('All'))
  await act(async () => void fireEvent.click(button('Take out all of it')))
  expect(mockSend.out.mock.calls[0][1]).toBe('all')
})

it('says of the 1 XLM a pool locks when it comes back, and what the way out costs', async () => {
  await show()
  choose(/XLM and USDC/)
  const block = screen.getByRole('region', { name: /^Put in or take out/ })
  expect(block.textContent).toContain('Locked by the network1 XLM')
  expect(block.textContent).toContain('The first time in a pool locks 1 XLM. It stays yours, and it comes back when you take everything out.')
  // This account cannot hold AQUA yet, and the line for that is not the pool's.
  choose(/XLM and AQUA/)
  const other = screen.getByRole('region', { name: /^Put in or take out/ })
  expect(other.textContent).toContain('The first time in a pool locks 1.5 XLM. It stays yours, and 1 XLM of it comes back when you take everything out.')
})

it.each([
  ['enough XLM', 100n * ONE, 'up to 0.02 XLM', 'The 1 XLM locked for this pool comes back too.'],
  ['XLM for one fee only', 150_000n, 'up to 0.01 XLM', 'The 1 XLM locked for this pool stays locked.'],
])('says what taking everything out costs and gives back, with %s', async (_name, xlm, fee, lock) => {
  mockAccount.mockResolvedValue(account({ xlm, lines: [main], shares: { [main]: 3n * ONE } }))
  await show()
  fireEvent.click(button('Take out of XLM and USDC'))
  const block = screen.getByRole('region', { name: /^Put in or take out/ })
  // Before anything is chosen the block shows all of it.
  for (const chosen of [null, 'All']) {
    if (chosen) fireEvent.click(button(chosen))
    expect(block.textContent).toContain(`Network fee${fee}`)
    expect(block.textContent).toContain(lock)
  }
  fireEvent.click(button('50%'))
  expect(block.textContent).toContain('Network feeup to 0.01 XLM')
  expect(block.textContent).not.toContain('1 XLM locked')
  expect(button('Take out 50%').disabled).toBe(false)
})

it.each([
  ['comes back', null, 'Done. Your XLM and USDC are back in your spending account.'],
  ['stays locked', 'The 1 XLM is still locked.', 'Done. Your XLM and USDC are back in your spending account. The 1 XLM is still locked.'],
])('says at the end of a take-out when the 1 XLM %s', async (_name, stillLocked, said) => {
  const hash = 'ab'.repeat(32)
  mockSend.out.mockResolvedValue({ hash, stillLocked })
  mockAccount.mockResolvedValue(account({ lines: [main], shares: { [main]: 3n * ONE } }))
  await show()
  fireEvent.click(button('Take out of XLM and USDC'))
  fireEvent.click(button('All'))
  await act(async () => void fireEvent.click(button('Take out all of it')))
  expect(screen.getByText(/^Done\./).textContent).toBe(said)
  expect(screen.getByRole('link', { name: 'See the transaction' }).getAttribute('href')).toContain(hash)
})

it('shows what each pool gives back, its worth and the share', async () => {
  mockAccount.mockResolvedValue(account({ lines: [main], shares: { [main]: 3n * ONE } }))
  await show()
  const yours = screen.getByRole('region', { name: 'Yours' })
  expect(yours.textContent).toContain('$20.00')
  expect(yours.textContent).toContain('90.00 XLM and 10.00 USDC if you took it out now. 0.1% of the pool.')
})

it('never says nothing or zero for a pool or a price that was not read', async () => {
  mockAccount.mockResolvedValue(account({ lines: [main, aqua], shares: { [main]: 3n * ONE, [aqua]: ONE } }))
  mockRead.mockResolvedValue(read({ [main]: { status: 'error' } }, { [`AQUA:${AQUA_MAINNET_ISSUER}`]: null }))
  await show()
  const yours = screen.getByRole('region', { name: 'Yours' })
  expect(yours.textContent).toMatch(/shares in a pool that could not be read just now/)
  expect(yours.textContent).toMatch(/worth could not be read/)
  expect(yours.textContent).not.toMatch(/\$0/)
})

it('says so when the account, or every pool, was not read', async () => {
  mockAccount.mockRejectedValue(new Error('offline'))
  mockRead.mockRejectedValue(new Error('offline'))
  await show()
  expect(screen.getByText('What you have in the pools could not be read just now.')).toBeTruthy()
  expect(screen.getByText(/^The pools could not be read just now/)).toBeTruthy()
})

it('lets an old position in an unverified token out, and nothing more in', async () => {
  mockAccount.mockResolvedValue(account({ lines: [gold], shares: { [gold]: ONE } }))
  mockRead.mockResolvedValue(read({ [gold]: ok(XLM, GOLD, '900.0000000', '900.0000000') }))
  await show()
  expect(mockRead.mock.calls.flatMap(([ids]) => ids)).toContain(gold)
  expect(screen.queryByRole('button', { name: /^Put in more/ })).toBeNull()
  choose(/XLM and GOLD/)
  fireEvent.click(button('50%'))
  expect(button('Take out 50%').disabled).toBe(false)
  fireEvent.click(screen.getByRole('radio', { name: 'Put in' }))
  const why = new RegExp(`has not verified GOLD, from ${stranger.slice(0, 4)}…${stranger.slice(-4)}, so`)
  expect(screen.getByRole('region', { name: 'Yours' }).textContent).toMatch(why)
  expect(screen.getByRole('status').textContent).toMatch(why)
  expect(screen.queryByLabelText('GOLD')).toBeNull()
})

it('sends nothing without a spending account', async () => {
  mockOwner.mockReturnValue(null)
  await show()
  expect(mockAccount).not.toHaveBeenCalled()
  choose(/XLM and USDC/)
  fireEvent.change(screen.getByLabelText('XLM'), { target: { value: '9' } })
  expect((screen.getByRole('button', { name: /^Put in 9/ }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText(/no spending account yet/)).toBeTruthy()
})

it('shows only the unconfirmed transaction until the network says what came of it', async () => {
  const hash = 'cd'.repeat(32)
  const now = Math.floor(Date.now() / 1000)
  mockSend.put.mockRejectedValue(new UnconfirmedTransactionError('no answer', hash, now + 80))
  await show()
  choose(/XLM and USDC/)
  fireEvent.change(screen.getByLabelText('XLM'), { target: { value: '9' } })
  await act(async () => void fireEvent.click(button('Put in 9 XLM and 1 USDC')))
  expect(screen.getByRole('heading', { name: 'Not confirmed yet' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'See the transaction' }).getAttribute('href')).toContain(hash)
  expect(screen.queryByText(/failed/i)).toBeNull()
  expect(screen.queryByRole('button', { name: /Put in/ })).toBeNull()
  globalThis.fetch = jest.fn(async (url: string) =>
    url.includes('/ledgers')
      ? { ok: true, json: async () => ({ _embedded: { records: [{ closed_at: new Date().toISOString() }] } }) }
      : { ok: true, json: async () => ({ successful: true }) }) as unknown as typeof fetch
  if (!('timeout' in AbortSignal)) Object.assign(AbortSignal, { timeout: () => undefined })
  const answer = later()
  mockAccount.mockReturnValue(answer.answer)
  await act(async () => void fireEvent.click(button('Ask now')))
  expect(screen.getByText('It went through. Your money is in the XLM and USDC pool.')).toBeTruthy()
  expect(button('The most you can put in').disabled).toBe(true)
  await answer.give(account())
  expect(button('The most you can put in').disabled).toBe(false)
  expect(sentPoolTx(me)).toBeNull()
  expect((screen.getByLabelText('XLM') as HTMLInputElement).value).toBe('')
})

it('opens on a transaction kept from an earlier visit, and still reads what is there', async () => {
  keepSentPoolTx(me, { hash: 'ef'.repeat(32), validUntil: Math.floor(Date.now() / 1000) + 60, what: 'take-out', pool: 'XLM and USDC' })
  mockAccount.mockResolvedValue(account({ lines: [main], shares: { [main]: 3n * ONE } }))
  await show()
  expect(screen.getByRole('heading', { name: 'Not confirmed yet' })).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Yours' }).textContent).toContain('$20.00')
  expect(button('Take out of XLM and USDC').disabled).toBe(true)
  choose(/XLM and AQUA/)
  expect(screen.queryByLabelText('XLM')).toBeNull()
})

it('shows a dash, never zero, when the account is not known while taking out', async () => {
  mockAccount.mockResolvedValueOnce(account({ lines: [main], shares: { [main]: 3n * ONE } })).mockRejectedValue(new Error('offline'))
  await show()
  fireEvent.click(button('Take out of XLM and USDC'))
  fireEvent.click(button('All'))
  const block = screen.getByRole('region', { name: /^Put in or take out/ })
  expect(block.textContent).toContain('You get90.00 XLM and 10.00 USDC')
  await act(async () => void fireEvent.click(button('Read again')))
  expect(block.textContent).toContain('You get—')
  expect(block.textContent).toContain('Worth—')
  expect(block.textContent).toContain('Network fee—')
  expect(block.textContent).not.toMatch(/\b0 (XLM|USDC)|\$0/)
  expect([button('All'), button('50%'), button('Take out')].every(({ disabled }) => disabled)).toBe(true)
})

it('says when a pool is left out for want of a price, and keeps asking about it', async () => {
  jest.useFakeTimers()
  try {
    mockRead.mockResolvedValue(read({}, { XLM: null, [`AQUA:${AQUA_MAINNET_ISSUER}`]: null }))
    await show()
    expect(screen.queryByRole('radio', { name: /XLM and AQUA/ })).toBeNull()
    expect(screen.getByRole('alert').textContent).toMatch(/^XLM and AQUA is not shown just now/)
    mockRead.mockClear().mockResolvedValue(read())
    await act(async () => void (await jest.advanceTimersByTimeAsync(60_000)))
    expect(mockRead.mock.calls[0][0]).toContain(aqua)
    expect(screen.getByRole('radio', { name: /XLM and AQUA/ })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  } finally {
    jest.useRealTimers()
  }
})

/** An account's answer, given when the test says. */
const later = () => {
  let give!: (value: unknown) => void
  return { answer: new Promise((resolve) => { give = resolve }), give: (value: unknown) => act(async () => give(value)) }
}

it('asks for the account first, and for the pools as soon as it has answered', async () => {
  const slow = later()
  mockAccount.mockReturnValue(slow.answer)
  await show()
  expect(mockAccount).toHaveBeenCalledTimes(1)
  expect(mockRead).not.toHaveBeenCalled()
  await slow.give(account())
  expect(screen.getByRole('radio', { name: /XLM and USDC/ })).toBeTruthy()
})

it('shows the pools while the account has not answered', async () => {
  jest.useFakeTimers()
  try {
    mockAccount.mockReturnValue(new Promise(() => {}))
    await show()
    await act(async () => void (await jest.advanceTimersByTimeAsync(2_000)))
    choose(/XLM and USDC/)
    fireEvent.click(screen.getByRole('radio', { name: 'Take out' }))
    expect(screen.getByRole('region', { name: /^Put in or take out/ }).textContent).toContain('You get—')
  } finally {
    jest.useRealTimers()
  }
})

it('does not show or use what the account had before the last transaction', async () => {
  const [before, after] = [later(), later()]
  mockSend.out.mockResolvedValue({ hash: 'ab'.repeat(32), stillLocked: null })
  mockAccount.mockResolvedValueOnce(account({ lines: [main], shares: { [main]: 3n * ONE } })).mockReturnValueOnce(before.answer).mockReturnValueOnce(after.answer)
  await show()
  fireEvent.click(button('Take out of XLM and USDC'))
  fireEvent.click(button('All'))
  // This one is asked before the transaction, and answers after it.
  fireEvent.click(button('Read again'))
  await act(async () => void fireEvent.click(button('Take out all of it')))
  expect(screen.getByText(/^Done\./)).toBeTruthy()
  const unknown = () => {
    expect(screen.queryByRole('region', { name: 'Yours' })).toBeNull()
    expect([button('All'), button('Take out')].every(({ disabled }) => disabled)).toBe(true)
  }
  unknown()
  await before.give(account({ lines: [main], shares: { [main]: 3n * ONE } }))
  unknown()
  await after.give(account({ xlm: 190n * ONE, lines: [main] }))
  expect(screen.getByText('You have nothing in this pool.')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Put in' }))
  expect(button('The most you can put in').disabled).toBe(false)
})

it('says a pool of theirs did not answer, and asks about it again with the rest', async () => {
  mockAccount.mockResolvedValue(account({ lines: [gold], shares: { [gold]: ONE } }))
  mockRead.mockImplementation(async (ids: string[]) => {
    if (ids.length === 1) throw new Error('offline')
    return read()
  })
  await show()
  expect(screen.getByRole('region', { name: 'Yours' }).textContent).toMatch(/shares in a pool that could not be read just now/)
  await act(async () => void fireEvent.click(button('Read again')))
  expect(mockRead.mock.calls[2][0].length).toBeGreaterThan(1)
  expect(mockRead.mock.calls[2][0]).toContain(gold)
})

it('keeps a pool of theirs as it last answered, and says when that was, while it does not answer', async () => {
  mockAccount.mockResolvedValue(account({ lines: [main, gold], shares: { [main]: 3n * ONE, [gold]: ONE } }))
  const at = new Date(2026, 11, 22, 14, 5).getTime()
  const [silent, theirs] = [{ status: 'error', busy: true, at: at + 60_000 }, ok(XLM, GOLD, '900.0000000', '900.0000000')]
  // The second is of no token Veil verifies, so it is first read when the account is known.
  mockRead.mockImplementation(async (ids: string[]) => (ids.length === 1 ? { answers: { [gold]: { ...theirs, at } }, prices: {} } : read({ [main]: { ...ok(XLM, USDC, '90000.0000000', '10000.0000000'), at } })))
  await show()
  const yours = () => screen.getByRole('region', { name: 'Yours' }).textContent!
  const before = yours()
  expect(before).not.toMatch(/did not answer/)
  for (let times = 0; times < 2; times++) {
    mockRead.mockResolvedValue(read({ [main]: silent, [gold]: silent }))
    await act(async () => void fireEvent.click(button('Read again')))
    expect(yours()).toContain('90.00 XLM and 10.00 USDC if you took it out now.')
    expect(yours().match(/This pool did not answer just now\. What is shown is from (02:05 PM|14:05)\./g)).toHaveLength(2)
    expect(button('Take out of XLM and GOLD').disabled).toBe(false)
    expect(screen.queryByText(/may be missing here/)).toBeNull()
  }
  mockRead.mockResolvedValue(read({ [gold]: theirs }))
  await act(async () => void fireEvent.click(button('Read again')))
  expect(yours()).toBe(before)
})

it('reads only the pools on the list and theirs again by itself, and all of them when asked to', async () => {
  jest.useFakeTimers()
  try {
    mockAccount.mockResolvedValue(account({ lines: [gold], shares: { [gold]: ONE } }))
    mockRead.mockImplementation(async (ids: string[]) => (ids.length === 1 ? { answers: { [gold]: ok(XLM, GOLD, '900.0000000', '900.0000000') }, prices: {} } : read()))
    await show()
    const all = Math.max(...mockRead.mock.calls.map(([ids]) => ids.length))
    mockRead.mockClear()
    await act(async () => void (await jest.advanceTimersByTimeAsync(60_000)))
    expect(mockRead.mock.calls.map(([ids]) => [...ids].sort())).toEqual([[main, aqua, gold].sort()])
    mockRead.mockClear()
    await act(async () => void fireEvent.click(button('Read again')))
    expect(mockRead.mock.calls[0][0]).toHaveLength(all + 1)
  } finally {
    jest.useRealTimers()
  }
})

it('sends once however often it is pressed', async () => {
  mockAccount.mockResolvedValue(account({ lines: [main], shares: { [main]: 3n * ONE } }))
  for (const send of [mockSend.put, mockSend.out]) send.mockReturnValue(new Promise(() => {}))
  const { unmount } = await act(async () => render(<PoolsPage />))
  choose(/XLM and USDC/)
  fireEvent.change(screen.getByLabelText('XLM'), { target: { value: '9' } })
  const put = button('Put in 9 XLM and 1 USDC')
  fireEvent.click(put)
  fireEvent.click(put)
  expect(mockSend.put).toHaveBeenCalledTimes(1)
  unmount()
  await show()
  fireEvent.click(button('Take out of XLM and USDC'))
  fireEvent.click(button('All'))
  const out = button('Take out all of it')
  fireEvent.click(out)
  fireEvent.click(out)
  expect(mockSend.out).toHaveBeenCalledTimes(1)
})

describe('coming to the block', () => {
  const scrolled = jest.fn()
  beforeEach(() => {
    jest.useFakeTimers()
    Element.prototype.scrollIntoView = scrolled
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5_000 } as DOMRect)
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })
  const settle = () => act(async () => void (await jest.advanceTimersByTimeAsync(10)))

  it('scrolls for a pool picked by hand, and stays with the keyboard in the list', async () => {
    await show()
    const row = screen.getByRole('radio', { name: /XLM and AQUA/ })
    fireEvent.keyDown(row, { key: 'ArrowDown' })
    fireEvent.click(row)
    await settle()
    expect(screen.getByRole('region', { name: /XLM and AQUA/ })).toBeTruthy()
    expect(scrolled).not.toHaveBeenCalled()
    const other = screen.getByRole('radio', { name: /XLM and USDC/ })
    fireEvent.pointerDown(other.closest('label')!)
    fireEvent.click(other)
    await settle()
    expect(scrolled).toHaveBeenCalledTimes(1)
  })
  it('takes the focus along from Yours', async () => {
    mockAccount.mockResolvedValue(account({ lines: [main], shares: { [main]: 3n * ONE } }))
    await show()
    fireEvent.click(button('Take out of XLM and USDC'))
    await settle()
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Put in or take out, XLM and USDC' }))
    expect(scrolled).toHaveBeenCalledTimes(1)
  })
})
