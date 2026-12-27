// @stellar/stellar-sdk needs TextEncoder at module load; jsdom omits it.
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

import { Keypair } from '@stellar/stellar-sdk'

import { fetchPrice, usdValue } from '../fetchPrice'
import { BLEND_TEST_USDC_ISSUER, USDT0_MAINNET_ISSUER } from '../assets'
import * as network from '../network'

describe("Blend's test USDC, which the yield screen lends on testnet", () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
    jest.restoreAllMocks()
  })

  it("is a test dollar on testnet, as Circle's testnet USDC is, without network request", async () => {
    const spy = jest.fn()
    global.fetch = spy as unknown as typeof fetch
    jest.spyOn(network, 'getNetworkName').mockReturnValue('testnet')
    await expect(fetchPrice('USDC', BLEND_TEST_USDC_ISSUER)).resolves.toBe(1.0)
    expect(spy).not.toHaveBeenCalled()
  })

  it('is priced like any other asset on mainnet, never treated as 1.0', async () => {
    const spy = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ price: 0.005 }) })
    global.fetch = spy as unknown as typeof fetch
    jest.spyOn(network, 'getNetworkName').mockReturnValue('mainnet')
    await expect(fetchPrice('USDC', BLEND_TEST_USDC_ISSUER)).resolves.toBe(0.005)
    expect(spy).toHaveBeenCalled()
  })
})

describe('wallet fetchPrice - USDT0 & dollar stablecoins (Issue #790)', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
    jest.clearAllMocks()
  })

  it('treats verified USDT0 as a dollar stablecoin (price = 1.0) without network request', async () => {
    const spy = jest.fn()
    global.fetch = spy as unknown as typeof fetch
    await expect(fetchPrice('USDT0', USDT0_MAINNET_ISSUER)).resolves.toBe(1.0)
    await expect(fetchPrice('USDT0', undefined)).resolves.toBe(1.0)
    expect(spy).not.toHaveBeenCalled()
  })

  it('treats USDC as a dollar stablecoin (price = 1.0) without network request', async () => {
    const spy = jest.fn()
    global.fetch = spy as unknown as typeof fetch
    await expect(fetchPrice('USDC', null)).resolves.toBe(1.0)
    expect(spy).not.toHaveBeenCalled()
  })

  it('routes impostor USDT0 by code:issuer rather than treating it as 1.0', async () => {
    const FAKE_ISSUER = 'GC35JBERU4SFTDVOF32A2SIJN5FHSLSZFZSGP6VVFWCZNDVGJFLQBANK'
    const spy = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ price: 0.005 }),
    })
    global.fetch = spy as unknown as typeof fetch

    const price = await fetchPrice('USDT0', FAKE_ISSUER)
    expect(price).toBe(0.005)
    expect(spy).toHaveBeenCalledWith(
      expect.stringContaining(`/price/USDT0%3A${FAKE_ISSUER}/`),
      expect.any(Object),
    )
  })

  it('computes usdValue correct to 7 decimal places', () => {
    const balance = '123.4567891'
    const price = 1.0
    expect(usdValue(balance, price)).toBe(123.4567891)

    const fractionalPrice = 0.5
    expect(usdValue('10.0000002', fractionalPrice)).toBe(5.0000001)
  })
})

// Anybody can make a coin and give it any code. Only XLM itself has no issuer.
describe('a coin that only has the code of XLM', () => {
  const realFetch = global.fetch
  let asked: string[]
  beforeEach(() => {
    asked = []
    // At Lens and on the exchange only XLM itself has a price.
    global.fetch = jest.fn(async (url: unknown) => {
      asked.push(decodeURIComponent(String(url)))
      const has = String(url).includes('native')
      const offers = has ? [{ price: '0.1' }] : []
      return String(url).includes('/order_book')
        ? { ok: true, json: async () => ({ bids: offers, asks: offers }) }
        : { ok: has, json: async () => ({ price: 0.1 }) }
    }) as unknown as typeof fetch
  })
  afterEach(() => {
    global.fetch = realFetch
  })

  it.each(['XLM', 'xlm'])('is asked for by its issuer, and has no part in the price of XLM: %s', async (code) => {
    const issuer = Keypair.random().publicKey()
    await expect(fetchPrice(code, issuer)).resolves.toBeNull()
    expect(asked).toEqual([
      expect.stringContaining(`/price/${code}:${issuer}/`),
      expect.stringContaining(`selling_asset_code=${code}&selling_asset_issuer=${issuer}`),
    ])
    await expect(fetchPrice('XLM', null)).resolves.toBe(0.1)
  })

  it('is no reason either to price another coin as XLM when nobody says its issuer', async () => {
    await expect(fetchPrice('EURC', null)).resolves.toBeNull()
    expect(asked).toEqual([])
  })
})

/**
 * What happens when the oracle is not there.
 *
 * Lens was suspended on 2026-10-05 and the web wallet showed no prices at all,
 * while mobile kept pricing balances — because mobile had an order-book fallback
 * and this module did not. Two copies of the same function, one of them better,
 * and the outage is what revealed which.
 */
describe('falls back to the SDEX order book when Lens is unavailable', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
    jest.clearAllMocks()
  })

  const book = (bid: string, ask: string) => ({
    ok: true,
    json: async () => ({ bids: [{ price: bid }], asks: [{ price: ask }] }),
  })

  it('quotes the mid of the book when Lens returns a non-2xx', async () => {
    const spy = jest.fn(async (url: unknown) =>
      String(url).includes('/order_book')
        ? (book('0.2217832', '0.2219707') as never)
        : ({ ok: false, status: 503 } as never),
    )
    global.fetch = spy as unknown as typeof fetch

    await expect(fetchPrice('XLM', null)).resolves.toBeCloseTo(0.22187695, 8)
    expect(spy.mock.calls.some(([u]) => String(u).includes('/order_book'))).toBe(true)
  })

  it('falls back when Lens throws rather than answers', async () => {
    const spy = jest.fn(async (url: unknown) => {
      if (String(url).includes('/order_book')) return book('1.0', '1.1') as never
      throw new Error('ECONNREFUSED')
    })
    global.fetch = spy as unknown as typeof fetch

    await expect(fetchPrice('XLM', null)).resolves.toBeCloseTo(1.05, 6)
  })

  it('returns null rather than a one-sided price', async () => {
    // Taking whichever side exists would quote a price nobody will trade at.
    const spy = jest.fn(async (url: unknown) =>
      String(url).includes('/order_book')
        ? ({ ok: true, json: async () => ({ bids: [{ price: '0.22' }], asks: [] }) } as never)
        : ({ ok: false, status: 503 } as never),
    )
    global.fetch = spy as unknown as typeof fetch

    await expect(fetchPrice('XLM', null)).resolves.toBeNull()
  })

  describe('while Lens is silent', () => {
    let answer: (price: unknown) => void
    const asked = (spy: jest.Mock) => spy.mock.calls.filter(([u]) => String(u).includes('/order_book')).length
    const silent = (exchange: unknown) =>
      jest.fn((url: unknown) =>
        String(url).includes('/order_book')
          ? Promise.resolve(exchange)
          : new Promise((resolve) => {
              answer = (price) => resolve({ ok: true, json: async () => ({ price }) })
            }),
      )
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    it('asks the exchange after a second and uses its price', async () => {
      const spy = silent(book('1.0', '1.1'))
      global.fetch = spy as unknown as typeof fetch
      const price = fetchPrice('XLM', null)
      await jest.advanceTimersByTimeAsync(999)
      expect(asked(spy)).toBe(0)
      await jest.advanceTimersByTimeAsync(1)
      expect(asked(spy)).toBe(1)
      await expect(price).resolves.toBeCloseTo(1.05, 6)
    })

    it('still takes a late answer from Lens when the exchange has no price', async () => {
      global.fetch = silent({ ok: false, status: 404 }) as unknown as typeof fetch
      const price = fetchPrice('XLM', null)
      await jest.advanceTimersByTimeAsync(2_000)
      answer(0.5)
      await expect(price).resolves.toBe(0.5)
    })

    it('has no price when neither does', async () => {
      global.fetch = silent({ ok: false, status: 404 }) as unknown as typeof fetch
      const price = fetchPrice('XLM', null)
      await jest.advanceTimersByTimeAsync(2_000)
      answer('not a number')
      await expect(price).resolves.toBeNull()
    })
  })

  it('leaves a book alone for a while when Horizon says it is asked too often, and no other', async () => {
    const asked: string[] = []
    let answer: unknown = { ok: false, status: 429 }
    global.fetch = jest.fn(async (url: unknown) => {
      if (!String(url).includes('/order_book')) return { ok: false, status: 503 }
      asked.push(String(url).includes('=native') ? 'XLM' : 'EURC')
      return answer
    }) as unknown as typeof fetch
    const later = jest.spyOn(Date, 'now')
    const now = Date.now()
    const issuer = Keypair.random().publicKey()
    expect(await fetchPrice('XLM', null)).toBeNull()
    answer = book('1.0', '1.1')
    expect(await fetchPrice('XLM', null)).toBeNull()
    expect(await fetchPrice('EURC', issuer)).toBeCloseTo(1.05, 6)
    expect(asked).toEqual(['XLM', 'EURC'])
    // A while later, and also when the device's clock was set back meanwhile.
    for (const time of [now + 15_000, now - 3_600_000]) {
      later.mockReturnValue(time)
      expect(await fetchPrice('XLM', null)).toBeCloseTo(1.05, 6)
    }
    later.mockRestore()
  })

  it('still prefers Lens when it answers', async () => {
    const spy = jest.fn(async (url: unknown) =>
      String(url).includes('/order_book')
        ? (book('9', '9') as never)
        : ({ ok: true, json: async () => ({ price: 0.5 }) } as never),
    )
    global.fetch = spy as unknown as typeof fetch

    await expect(fetchPrice('XLM', null)).resolves.toBe(0.5)
    expect(spy.mock.calls.some(([u]) => String(u).includes('/order_book'))).toBe(false)
  })
})

