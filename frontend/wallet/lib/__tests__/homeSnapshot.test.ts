/**
 * What Home remembers between visits: it must come back after a reload, and it
 * must never show one wallet's numbers, or one network's, under another.
 */

let mockNetwork = 'testnet'
jest.mock('../network', () => ({
  getNetworkName: () => mockNetwork,
  namespacedStorageAdapter: { getItem: (key: string) => localStorage.getItem(key) },
}))

type Snapshot = typeof import('../homeSnapshot')

/** The module as a page load finds it: nothing in memory, storage as it was left. */
function pageLoad(): Snapshot {
  jest.resetModules()
  return jest.requireActual('../homeSnapshot')
}

beforeEach(() => {
  mockNetwork = 'testnet'
  localStorage.clear()
  // The wallet this browser has.
  localStorage.setItem('invisible_wallet_address', 'wallet-a')
})

afterEach(() => jest.restoreAllMocks())

describe('what Home remembers', () => {
  it('knows nothing at first, and the last numbers after a reload', () => {
    const first = pageLoad()
    expect(first.homeOf('wallet-a')).toEqual(first.EMPTY_HOME)
    first.updateHome('wallet-a', { spendingXlm: 12.5, balancesAt: 1000 })

    const second = pageLoad()
    expect(second.homeOf('wallet-a')).toMatchObject({ spendingXlm: 12.5, balancesAt: 1000, lending: null })
  })

  it('is the same object until something changes, and tells its listeners when it does', () => {
    const { homeOf, updateHome, subscribeHome } = pageLoad()
    const before = homeOf('wallet-a')
    expect(homeOf('wallet-a')).toBe(before)

    const told = jest.fn()
    const stop = subscribeHome(told)
    updateHome('wallet-a', { spendingXlm: 1 })
    expect(told).toHaveBeenCalledTimes(1)
    expect(homeOf('wallet-a')).not.toBe(before)

    stop()
    updateHome('wallet-a', { spendingXlm: 2 })
    expect(told).toHaveBeenCalledTimes(1)
  })

  it('drops a read that ends after another wallet was opened', () => {
    const { homeOf, updateHome } = pageLoad()
    homeOf('wallet-a')
    homeOf('wallet-b')
    updateHome('wallet-a', { spendingXlm: 99 })

    expect(homeOf('wallet-b').spendingXlm).toBeNull()
    expect(homeOf('wallet-a').spendingXlm).toBeNull()
  })

  it('keeps the two networks apart', () => {
    const testnet = pageLoad()
    testnet.homeOf('wallet-a')
    testnet.updateHome('wallet-a', { spendingXlm: 10_000 })

    mockNetwork = 'mainnet'
    expect(pageLoad().homeOf('wallet-a').spendingXlm).toBeNull()
  })

  it('starts from nothing when what is stored is another version’s, or not ours', () => {
    const home = { spendingXlm: 5 }
    localStorage.setItem('veil_home:testnet:wallet-a', JSON.stringify({ version: 0, home }))
    localStorage.setItem('veil_home:testnet:wallet-b', 'not json')

    const { homeOf, EMPTY_HOME } = pageLoad()
    expect(homeOf('wallet-a')).toEqual(EMPTY_HOME)
    expect(homeOf('wallet-b')).toEqual(EMPTY_HOME)
  })

  it('still holds the numbers for the visit when storage is full', () => {
    const { homeOf, updateHome } = pageLoad()
    homeOf('wallet-a')
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })

    updateHome('wallet-a', { spendingXlm: 3 })
    expect(homeOf('wallet-a').spendingXlm).toBe(3)
  })
})

describe('forgetting', () => {
  it('forgets this network’s wallets, and nothing else', () => {
    localStorage.setItem('veil_home:mainnet:wallet-a', 'mainnet numbers')
    localStorage.setItem('veil_currency', 'NGN')
    const { homeOf, updateHome, forgetHome } = pageLoad()
    homeOf('wallet-a')
    updateHome('wallet-a', { spendingXlm: 1 })

    forgetHome()

    expect(localStorage.getItem('veil_home:testnet:wallet-a')).toBeNull()
    expect(localStorage.getItem('veil_home:mainnet:wallet-a')).toBe('mainnet numbers')
    expect(localStorage.getItem('veil_currency')).toBe('NGN')
  })

  it('keeps nothing of a wallet removed in another tab, though its page is still open here', () => {
    const { homeOf, updateHome } = pageLoad()
    homeOf('wallet-a')
    localStorage.clear()

    updateHome('wallet-a', { spendingXlm: 7 })
    homeOf('wallet-a')
    updateHome('wallet-a', { spendingXlm: 8 })

    expect(localStorage.getItem('veil_home:testnet:wallet-a')).toBeNull()
  })

  it('does not let a read that was still running bring a removed wallet back', () => {
    const { homeOf, updateHome, forgetHome } = pageLoad()
    homeOf('wallet-a')
    forgetHome()
    updateHome('wallet-a', { spendingXlm: 7 })

    expect(localStorage.getItem('veil_home:testnet:wallet-a')).toBeNull()
    expect(homeOf('wallet-a').spendingXlm).toBeNull()
  })
})
