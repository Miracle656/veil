/**
 * Whether money can be put in through the yield screen on mainnet: closed to
 * all until the owner opens it, open to a browser that asked to try it, and
 * the limits on a deposit while it is new.
 */
jest.mock('../network', () => ({ getNetworkName: () => 'mainnet' }))

import { depositLimits, limitRefusal, rememberTry, yieldIsOpen } from '../yield/open'
import { MAINNET_OPEN_TO_ALL } from '../yield/openToAll'

const USDC = 10_000_000n

beforeEach(() => localStorage.clear())
afterEach(() => jest.restoreAllMocks())

describe('the mainnet switch', () => {
  it('is off for everyone in the released code', () => {
    expect(MAINNET_OPEN_TO_ALL).toBe(false)
  })

  it('leaves testnet open, and mainnet closed', () => {
    expect(yieldIsOpen('testnet')).toBe(true)
    expect(yieldIsOpen('mainnet')).toBe(false)
    expect(yieldIsOpen('mainnet', true)).toBe(true)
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
