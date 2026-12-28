/**
 * Whether money can be put in through the yield screen on mainnet: what one line
 * opens and closes, open whatever it says to a browser that asked to try it, and
 * the limits on a deposit while it is new. The first test holds what that line is
 * today. Every other one sets it.
 */
jest.mock('../network', () => ({ getNetworkName: () => 'mainnet' }))
/** Stands in for the line in lib/yield/openToAll.ts. Closed to the public, unless a test opens it. */
const mockLine = { open: false }
jest.mock('../yield/openToAll', () => ({
  get MAINNET_OPEN_TO_ALL() {
    return mockLine.open
  },
}))

import { depositLimits, limitRefusal, rememberTry, yieldIsOpen } from '../yield/open'

const USDC = 10_000_000n

beforeEach(() => {
  localStorage.clear()
  mockLine.open = false
})
afterEach(() => jest.restoreAllMocks())

it('today the line in lib/yield/openToAll.ts closes mainnet to the public', () => {
  expect(jest.requireActual('../yield/openToAll').MAINNET_OPEN_TO_ALL).toBe(false)
})

describe('open to everyone', () => {
  beforeEach(() => {
    mockLine.open = true
  })

  it('is open on both networks to a browser that never saw the link', () => {
    expect(yieldIsOpen('testnet')).toBe(true)
    expect(yieldIsOpen('mainnet')).toBe(true)
    // With no network named it asks the wallet's own, mainnet here.
    expect(yieldIsOpen()).toBe(true)
    expect(localStorage.length).toBe(0)
  })

  it('is not changed by ?try=mainnet, or by storage that cannot be read', () => {
    expect(rememberTry('?try=mainnet')).toBe(true)
    expect(yieldIsOpen('mainnet')).toBe(true)
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(yieldIsOpen('mainnet')).toBe(true)
  })
})

describe('closed to the public', () => {
  it('leaves testnet open, and closes mainnet', () => {
    expect(yieldIsOpen('testnet')).toBe(true)
    expect(yieldIsOpen('mainnet')).toBe(false)
    expect(yieldIsOpen()).toBe(false)
  })

  it('opens mainnet for a browser that visited /yield?try=mainnet, and stays open on later visits', () => {
    expect(rememberTry('?try=mainnet')).toBe(true)
    expect(yieldIsOpen('mainnet')).toBe(true)
    expect(rememberTry('')).toBe(false)
    expect(yieldIsOpen('mainnet')).toBe(true)
  })

  it.each(['', '?try=', '?try=testnet', '?try=MAINNET', '?mainnet', '?tryout=mainnet'])('is not opened by %p', (search) => {
    expect(rememberTry(search)).toBe(false)
    expect(yieldIsOpen('mainnet')).toBe(false)
  })

  it('is closed when what is stored is anything else, or storage cannot be read', () => {
    localStorage.setItem('veil_yield_try', 'testnet')
    expect(yieldIsOpen('mainnet')).toBe(false)
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(yieldIsOpen('mainnet')).toBe(false)
  })
})

describe('the limits on a deposit', () => {
  it('are 1 to 100 USDC on mainnet, both included, and none on testnet', () => {
    expect(depositLimits('mainnet')).toEqual({ least: 1n * USDC, most: 100n * USDC })
    expect(depositLimits('testnet')).toBeNull()
    expect([1n * USDC, 100n * USDC].map((amount) => limitRefusal(amount, 'mainnet'))).toEqual([null, null])
    expect(limitRefusal(1n * USDC - 1n, 'mainnet')).toBe('While Yield is new on mainnet, a deposit is 1 to 100 USDC.')
    expect(limitRefusal(100n * USDC + 1n, 'mainnet')).toBe('While Yield is new on mainnet, a deposit is 1 to 100 USDC.')
    expect(limitRefusal(1n, 'testnet')).toBeNull()
  })
})
