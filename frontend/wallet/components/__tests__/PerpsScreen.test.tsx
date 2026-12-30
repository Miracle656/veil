/** The perps screen (app/perps), with stand-ins for the network and the passkey. */
import * as React from 'react'
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { React, TextDecoder, TextEncoder })

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

let mockQuery = ''
const mockDear = jest.fn(async () => false)
jest.mock('../../lib/testnetStorage', () => ({ storageIsDear: () => mockDear() }))
jest.mock('next/navigation', () => {
  const router = { push: jest.fn(), replace: jest.fn() }
  return { useRouter: () => router, useSearchParams: () => new URLSearchParams(mockQuery) }
})
jest.mock('../../hooks/useInactivityLock', () => ({ useInactivityLock: () => {} }))

// A second market with its own contract, whatever the wallet lists.
jest.mock('../../lib/perpsMarkets', () => {
  const real = jest.requireActual('../../lib/perpsMarkets')
  const btc = { ...real.DEFAULT_MARKET, slug: 'btc', code: 'BTC', name: 'Bitcoin', contract: 'CBTC', digits: 2 }
  const markets = [real.DEFAULT_MARKET, btc]
  return { ...real, PERPS_MARKETS: markets, marketBySlug: (slug: string) => markets.find((m) => m.slug === slug) ?? markets[0] }
})

const mockReads = { market: jest.fn(), holdings: jest.fn(), units: jest.fn() }
const mockOpen = jest.fn(async (..._args: unknown[]) => 'open-xdr')
const mockClose = jest.fn(async (..._args: unknown[]) => 'close-xdr')
const mockReturned = jest.fn()
// Each market is read by its listing; these answer by its contract.
jest.mock('../../lib/perps', () => ({
  ...jest.requireActual('../../lib/perps'),
  readMarket: (_net: unknown, listing: { contract: string }) => mockReads.market(listing.contract),
  readHoldings: (_net: unknown, listing: { contract: string }) => mockReads.holdings(listing.contract),
  buildOpenXdr: (...args: unknown[]) => mockOpen(...args),
  buildCloseXdr: (...args: unknown[]) => mockClose(...args),
  readReturned: () => mockReturned(),
}))
jest.mock('../../lib/perpsMarketData', () => ({
  ...jest.requireActual('../../lib/perpsMarketData'),
  readPrices: async () => [],
  readDayChange: async () => null,
  readTrades: async () => [],
}))
jest.mock('../../lib/priceGuard', () => ({
  ...jest.requireActual('../../lib/priceGuard'),
  readGuardInspection: async () => ({ verdict: 'Accepted', price: 1n, timestamp: 1, readings: [] }),
}))
const mockSpending = jest.fn((): string | null => 'GOWNER')
jest.mock('../../lib/feePayer', () => ({ peekFeePayerAddress: () => mockSpending() }))
const mockEmpty = jest.fn(async (_owner: string) => false)
jest.mock('../../lib/testMoney', () => ({ isEmptyTestAccount: (owner: string) => mockEmpty(owner), fillTestAccount: async () => {} }))
jest.mock('../../lib/payPerUse', () => ({
  spendingUnits: () => mockReads.units(),
  getTestUsdc: jest.fn(),
}))
const mockPasskey = jest.fn()
jest.mock('../../lib/passkeyAuth', () => ({ ...jest.requireActual('../../lib/passkeyAuth'), requirePasskey: () => mockPasskey() }))
const mockSend = jest.fn(async (_args: { xdr: string }) => 'f'.repeat(64))
jest.mock('../../lib/sorobanTx', () => ({ signAndSubmitSorobanXdr: (args: { xdr: string }) => mockSend(args) }))

import PerpsPage from '../../app/perps/page'
import { NotListedError, type PerpsHolding, type PerpsMarket } from '../../lib/perps'
import { DEFAULT_MARKET } from '../../lib/perpsMarkets'
import { TransactionFailedError } from '../../lib/txFailed'
import { UnconfirmedTransactionError } from '../../lib/txUnconfirmed'
import { walletLocal, walletSession } from '../../lib/walletStorage'

const USDC = 10_000_000n
const at = (price: bigint, maxLeverage = 10) =>
  ({
    config: { maxLeverage, feeBps: 10n, holdBpsPerDay: 3n, maintBps: 100n, liqFeeBps: 20n, minCollateral: 1_000_000n, maxPositions: 10 },
    pool: 300n * USDC, reserved: 0n, collateral: 0n, longSize: 0n, shortSize: 0n, price,
  }) as PerpsMarket
const XLM_PRICE = 12_000_000_000_000n
const BTC_PRICE = 4_576_356_000_000_000_000n

const position = { id: 1n, owner: 'GOWNER', long: true, collateral: 2n * USDC, size: 10n * USDC, entryPrice: BTC_PRICE, openedAt: 1 }
const heldInBtc = {
  position,
  quote: { position, price: BTC_PRICE, pnl: 0n, holdFee: 0n, closeFee: 0n, equity: 19_900_000n, liquidationPrice: 3_700_000_000_000_000_000n, liquidatable: false },
} as PerpsHolding
const xlmPosition = { ...position, id: 3n, entryPrice: XLM_PRICE, openedAt: 2 }
const heldInXlm = {
  position: xlmPosition,
  quote: { ...heldInBtc.quote!, position: xlmPosition, price: XLM_PRICE, liquidationPrice: 10_000_000_000_000n },
} as PerpsHolding
/** What the BTC contract does when it is not the market listed. */
const notListed = async (contract: string) => {
  if (contract === 'CBTC') throw new NotListedError({ code: 'BTC' })
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

beforeEach(() => {
  jest.clearAllMocks()
  mockQuery = ''
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/perps')
  walletSession.setItem('invisible_wallet_address', 'CWALLET')
  walletSession.setItem('veil_signer_secret', 'not a real key')
  mockReads.market.mockImplementation(async (contract: string) => at(contract === 'CBTC' ? BTC_PRICE : XLM_PRICE))
  mockReads.holdings.mockResolvedValue([])
  mockReads.units.mockResolvedValue(10n * USDC)
  mockSpending.mockReturnValue('GOWNER')
  mockPasskey.mockResolvedValue(undefined)
  mockReturned.mockResolvedValue(7n)
  mockSend.mockReset().mockResolvedValue('f'.repeat(64))
  mockEmpty.mockResolvedValue(false)
})

const opened = async () => {
  render(<PerpsPage />)
  await screen.findByText('10.00 USDC to spend')
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement

describe('the perps screen', () => {
  it('opens a trade in the market shown, after the passkey, and says which position it is', async () => {
    mockQuery = 'market=btc'
    await opened()
    fireEvent.click(screen.getByRole('radio', { name: 'Short' }))
    await act(async () => { fireEvent.click(button('Open 5x short')) })

    expect(mockPasskey).toHaveBeenCalledTimes(1)
    // The trade is built for the market's listing, which it checks the contract against.
    expect(mockOpen.mock.calls[0].slice(1)).toEqual([expect.objectContaining({ contract: 'CBTC' }), 'GOWNER', false, 2n * USDC, 5])
    expect(mockSend.mock.calls[0][0].xdr).toBe('open-xdr')
    expect((await screen.findByRole('status')).textContent).toContain('Opened a 5x short on BTC-USD with 2.00 USDC, as position 7.')
  })

  describe('when somebody else opens a position at the same moment', () => {
    const overtaken = () => new TransactionFailedError('It did not go through.', 'Transaction failed: FAILED', true)

    // Breaks: with many people trying it at once, one of every two reads that it did not go through.
    it('builds the open again and sends it, after the one approval', async () => {
      mockSend.mockRejectedValueOnce(overtaken()).mockRejectedValueOnce(overtaken())
      await opened()
      await act(async () => { fireEvent.click(button('Open 5x long')) })
      expect((await screen.findByRole('status')).textContent).toContain('Opened a 5x long')
      expect([mockOpen.mock.calls.length, mockSend.mock.calls.length, mockPasskey.mock.calls.length]).toEqual([3, 3, 1])
    })

    it('says why after the third time, and stops', async () => {
      mockSend.mockImplementation(async () => { throw overtaken() })
      await opened()
      await act(async () => { fireEvent.click(button('Open 5x long')) })
      expect((await screen.findByRole('alert')).textContent).toContain('somebody else opened a position at the same moment. Nothing moved')
      expect(mockSend).toHaveBeenCalledTimes(3)
    })

    // Breaks: an open that may have gone through is sent again, and opens two.
    it.each([
      ['may have gone through', new UnconfirmedTransactionError('no answer', 'f'.repeat(64), null)],
      ['failed for another reason', new TransactionFailedError('It did not go through.', 'Transaction failed: FAILED')],
    ])('sends no second one when the first %s', async (_what, error) => {
      mockSend.mockRejectedValue(error)
      await opened()
      await act(async () => { fireEvent.click(button('Open 5x long')) })
      await screen.findByRole('alert')
      expect(mockSend).toHaveBeenCalledTimes(1)
    })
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

  // Breaks: Open is offered to a wallet with nothing in it, and answers "Account not found: G…".
  it('offers no trade while the test wallet is empty, and says what to do', async () => {
    mockEmpty.mockResolvedValue(true)
    await opened()
    await screen.findByRole('button', { name: 'Fill it with test money' })
    expect(button('Open 5x long').disabled).toBe(true)
    expect(button('Get 10 test USDC').disabled).toBe(true)
    screen.getByText(/^Your test wallet is empty\. Fill it/)
  })

  // Breaks: the first thing a new visitor has to press is one or two screens down.
  it('says at the top that a trade needs test USDC, until there is some', async () => {
    mockReads.units.mockResolvedValue(null)
    render(<PerpsPage />)
    const first = within(await screen.findByRole('region', { name: 'Test USDC' }))
    mockReads.units.mockResolvedValue(10n * USDC)
    await act(async () => { fireEvent.click(first.getByRole('button', { name: 'Get 10 test USDC' })) })
    await screen.findByText('10.00 USDC to spend')
    expect(screen.queryByRole('region', { name: 'Test USDC' })).toBeNull()
  })

  it('does not say so to somebody whose USDC is in a position', async () => {
    mockReads.units.mockResolvedValue(0n)
    mockReads.holdings.mockImplementation(async (contract: string) => (contract === 'CBTC' ? [] : [heldInXlm]))
    render(<PerpsPage />)
    await screen.findByRole('button', { name: 'Close XLM-USD position 3' })
    expect(screen.queryByRole('region', { name: 'Test USDC' })).toBeNull()
  })

  it('sends nothing when the passkey is cancelled', async () => {
    mockPasskey.mockRejectedValue(Object.assign(new Error('The operation was cancelled.'), { name: 'NotAllowedError' }))
    await opened()
    await act(async () => { fireEvent.click(button('Open 5x long')) })
    expect((await screen.findByRole('status')).textContent).toContain('Cancelled. Nothing was sent.')
    expect(mockOpen).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('closes a position in its own market, whichever market is shown', async () => {
    mockReads.holdings.mockImplementation(async (contract: string) => (contract === 'CBTC' ? [heldInBtc] : []))
    mockReturned.mockResolvedValue(19_800_000n)
    await opened()
    const close = await screen.findByRole('button', { name: 'Close BTC-USD position 1' })
    await act(async () => { fireEvent.click(close) })
    expect(mockClose.mock.calls[0].slice(1)).toEqual([expect.objectContaining({ contract: 'CBTC' }), 'GOWNER', 1n])
    expect((await screen.findByRole('status')).textContent).toContain('Closed BTC-USD position 1. 1.98 USDC came back')
  })

  it('neither trades nor shows a market whose contract is not the one listed', async () => {
    mockQuery = 'market=btc'
    mockReads.market.mockImplementation(async (contract: string) => {
      await notListed(contract)
      return at(XLM_PRICE)
    })
    mockReads.holdings.mockImplementation(async (contract: string) => {
      await notListed(contract)
      return [heldInXlm]
    })
    await opened()
    await screen.findByText('The BTC-USD contract does not match Veil’s list, so trading it is off.')
    expect(screen.getByRole('alert').textContent).toBe('The BTC-USD contract does not match Veil’s list, so trading it is off.')

    // No trade can be opened in it, and none is built.
    const open = button('Open 5x long')
    expect(open.disabled).toBe(true)
    await act(async () => { fireEvent.click(open) })
    expect(mockOpen).not.toHaveBeenCalled()
    expect(mockPasskey).not.toHaveBeenCalled()

    // Its positions are not taken for none, and the other market's are still listed.
    screen.getByText('Your BTC positions could not be read.')
    screen.getByRole('button', { name: 'Close XLM-USD position 3' })
    expect(screen.queryByText(/^No open positions/)).toBeNull()
  })

  it('lists the positions it could read, and names the market it could not', async () => {
    mockReads.holdings.mockImplementation(async (contract: string) => {
      if (contract === 'CBTC') throw new Error('The network did not answer.')
      return [heldInXlm]
    })
    await opened()
    await screen.findByRole('button', { name: 'Close XLM-USD position 3' })
    screen.getByText('Your BTC positions could not be read.')
    expect(screen.queryByText(/^No open positions/)).toBeNull()
    expect(screen.getByRole('tab', { name: 'Positions (1)' }).getAttribute('aria-selected')).toBe('true')
  })

  it('keeps the positions a market showed when a later read of them fails, and says so', async () => {
    let reads = 0
    mockReads.holdings.mockImplementation(async (contract: string) => {
      if (contract !== 'CBTC') return []
      reads += 1
      if (reads > 1) throw new Error('The network did not answer.')
      return [heldInBtc]
    })
    await opened()
    await screen.findByRole('button', { name: 'Close BTC-USD position 1' })
    // A trade reads everything again, and this time the BTC market does not answer.
    await act(async () => { fireEvent.click(button('Open 5x long')) })
    await screen.findByText('Your BTC positions could not be read. Those listed for BTC are from the last read.')
    screen.getByRole('button', { name: 'Close BTC-USD position 1' })
  })

  it('reads by the spending account’s address, and says how to set one up when this device has none', async () => {
    mockSpending.mockReturnValue(null)
    render(<PerpsPage />)
    await screen.findByText(/This device has no spending account yet\./)
    expect(mockReads.holdings).not.toHaveBeenCalled()
  })

  it('offers the leverage the market’s contract allows, and uses no more', async () => {
    mockQuery = 'market=btc'
    mockReads.market.mockImplementation(async (contract: string) => (contract === 'CBTC' ? at(BTC_PRICE, 3) : at(XLM_PRICE)))
    await opened()
    const leverage = await screen.findByRole('radiogroup', { name: 'Leverage' })
    await waitFor(() =>
      expect(within(leverage).getAllByRole('radio').map((r) => r.textContent)).toEqual(['1x', '2x', '3x']),
    )
    // The 5x chosen before is used at the 3x this market allows.
    await act(async () => { fireEvent.click(button('Open 3x long')) })
    expect(mockOpen.mock.calls[0][5]).toBe(3)
  })

  it('changes market in place, and remembers it on this device', async () => {
    await opened()
    expect(button(/^XLM-USD/).getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(button(/^XLM-USD/))
    const dialog = screen.getByRole('dialog', { name: 'Markets' })
    fireEvent.click(within(dialog).getByRole('button', { name: /^BTC-USD/ }))
    expect(window.location.search).toBe('?market=btc')
    expect(walletLocal.getItem('veil_perps_market')).toBe('btc')
  })

  it('will not open a trade while the market has no agreed price', async () => {
    mockReads.market.mockResolvedValue({ ...at(XLM_PRICE), price: null })
    await opened()
    await waitFor(() => expect(button('Open 5x long').disabled).toBe(true))
    screen.getByText(/no agreed price for this market right now/)
  })

  it('does not call a balance it could not read none', async () => {
    mockReads.units.mockRejectedValue(new Error('offline'))
    render(<PerpsPage />)
    await screen.findByText('— USDC to spend')
    const account = screen.getByRole('region', { name: 'Your spending account' })
    expect(within(account).getAllByText('could not be read').length).toBeGreaterThan(0)
  })

  it('reads the market the wallet knows, by its contract', async () => {
    await opened()
    expect(mockReads.market.mock.calls.map(([contract]) => contract)).toEqual([DEFAULT_MARKET.contract, 'CBTC'])
  })
})
