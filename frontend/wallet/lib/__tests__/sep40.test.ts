/**
 * @jest-environment node
 *
 * Reading a SEP-40 price feed, from what Blend's testnet oracle and Veil's
 * price guard answered for XLM on 18 December 2026.
 */
import { nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'

import { TESTNET_PRICE_GUARD, readGuardPrice } from '../priceGuard'
import {
  formatSep40Price,
  parseSep40Decimals,
  parseSep40PriceData,
  priceGapBps,
  readSep40Decimals,
  readSep40LastPrice,
  readSep40Price,
  rescalePrice,
  sep40AssetKey,
  simulateCall,
  type Sep40Price,
} from '../sep40'
import { BLEND_TESTNET_MOCK_ORACLE, TESTNET_XLM_CONTRACT } from '../yield/testnet'
import { answerSimulations, asJson, recordedAnswer } from './fixtures/yield/testnetChain'

const net = { rpcUrl: 'https://rpc.invalid', networkPassphrase: 'Test SDF Network ; September 2015' }
const XLM = { stellar: TESTNET_XLM_CONTRACT }
/** XLM as a feed's `lastprice` takes it, as scValToNative gives it back. */
const xlmArgs = asJson([['Stellar', TESTNET_XLM_CONTRACT]])

function recorded(contract: string, fn: string, args = '[]'): xdr.ScVal {
  const answer = recordedAnswer({ contract, fn, args })
  if (!answer) throw new Error(`No recorded ${fn} for ${contract}.`)
  return answer
}

/** The two XLM prices read on 18 December 2026: Blend's mock oracle's, and the guard's. */
const oracle: Sep40Price = { price: 4_200_000n, timestamp: 1_797_584_575, decimals: 7 }
const guard: Sep40Price = { price: 11_670_717_538_657n, timestamp: 1_797_584_400, decimals: 14 }

afterEach(() => jest.restoreAllMocks())

describe('what a feed answers', () => {
  it("reads the price Blend's testnet oracle gave for XLM", () => {
    expect(parseSep40PriceData(recorded(BLEND_TESTNET_MOCK_ORACLE, 'lastprice', xlmArgs))).toEqual({
      price: 4_200_000n,
      timestamp: 1_797_584_575,
    })
  })

  it("reads the price Veil's price guard gave for XLM", () => {
    expect(parseSep40PriceData(recorded(TESTNET_PRICE_GUARD, 'lastprice', xlmArgs))).toEqual({
      price: 11_670_717_538_657n,
      timestamp: 1_797_584_400,
    })
  })

  it('reads the decimals each feed gave', () => {
    expect(parseSep40Decimals(recorded(BLEND_TESTNET_MOCK_ORACLE, 'decimals'))).toBe(7)
    expect(parseSep40Decimals(recorded(TESTNET_PRICE_GUARD, 'decimals'))).toBe(14)
  })

  it('reads no decimals from what cannot be one', () => {
    expect(parseSep40Decimals(nativeToScVal(39, { type: 'u32' }))).toBeNull()
    expect(parseSep40Decimals(xdr.ScVal.scvVoid())).toBeNull()
    expect(parseSep40Decimals(xdr.ScVal.scvString('7'))).toBeNull()
  })

  it('reads no price from None, or from a price that is not above zero', () => {
    expect(parseSep40PriceData(xdr.ScVal.scvVoid())).toBeNull()
    expect(parseSep40PriceData(nativeToScVal({ price: 0n, timestamp: 1n }, { type: { price: ['symbol', 'i128'], timestamp: ['symbol', 'u64'] } }))).toBeNull()
  })

  it('asks for an asset as SEP-40 spells it', () => {
    expect(scValToNative(sep40AssetKey(XLM))).toEqual(['Stellar', TESTNET_XLM_CONTRACT])
    expect(scValToNative(sep40AssetKey({ symbol: 'BTC' }))).toEqual(['Other', 'BTC'])
  })
})

describe('prices with different decimals', () => {
  it('moves a price to other decimals, rounding down when digits drop', () => {
    expect(rescalePrice(oracle, 14)).toBe(42_000_000_000_000n)
    expect(rescalePrice(guard, 7)).toBe(1_167_071n)
    expect(rescalePrice(oracle, 7)).toBe(4_200_000n)
  })

  it("puts the oracle's XLM price 259.87% above the guard's, and the guard's 72.21% below the oracle's", () => {
    expect(priceGapBps(oracle, guard)).toBe(25_987n)
    expect(priceGapBps(guard, oracle)).toBe(-7_221n)
  })

  it('finds no gap between the same price written with other decimals', () => {
    expect(priceGapBps({ price: 1_000_000n, timestamp: 0, decimals: 6 }, { price: 100_000_000_000_000n, timestamp: 0, decimals: 14 })).toBe(0n)
  })

  it('will not measure a gap against no price', () => {
    expect(() => priceGapBps(oracle, { price: 0n, timestamp: 0, decimals: 14 })).toThrow(RangeError)
  })

  it('writes a price for people, rounding half up', () => {
    expect(formatSep40Price(oracle)).toBe('0.4200')
    expect(formatSep40Price(guard)).toBe('0.1167')
    expect(formatSep40Price({ price: 11_675_000_000_000n, timestamp: 0, decimals: 14 })).toBe('0.1168')
    expect(formatSep40Price(oracle, 9)).toBe('0.420000000')
    expect(formatSep40Price({ price: 150_000_000_000_000n, timestamp: 0, decimals: 14 }, 0)).toBe('2')
  })
})

describe('reading a feed', () => {
  it('reads a price with the decimals the feed gives', async () => {
    const asked = answerSimulations()
    expect(await readSep40Price(BLEND_TESTNET_MOCK_ORACLE, XLM, net)).toEqual(oracle)
    expect(asked.map(({ contract, fn }) => [contract, fn]).sort()).toEqual([
      [BLEND_TESTNET_MOCK_ORACLE, 'decimals'],
      [BLEND_TESTNET_MOCK_ORACLE, 'lastprice'],
    ])
    expect(asked.find(({ fn }) => fn === 'lastprice')?.args).toBe(xlmArgs)
  })

  it('does not ask for decimals it is given', async () => {
    const asked = answerSimulations()
    expect(await readSep40Price(TESTNET_PRICE_GUARD, XLM, net, { decimals: 14 })).toEqual(guard)
    expect(asked.map(({ fn }) => fn)).toEqual(['lastprice'])
  })

  it('reads no price when the feed has none', async () => {
    answerSimulations((call) => (call.fn === 'lastprice' ? xdr.ScVal.scvVoid() : undefined))
    expect(await readSep40LastPrice(BLEND_TESTNET_MOCK_ORACLE, XLM, net)).toBeNull()
    expect(await readSep40Price(BLEND_TESTNET_MOCK_ORACLE, XLM, net)).toBeNull()
  })

  it('reads no price when the feed does not say its decimals', async () => {
    answerSimulations((call) => (call.fn === 'decimals' ? 'fail' : undefined))
    expect(await readSep40Decimals(BLEND_TESTNET_MOCK_ORACLE, net)).toBeNull()
    expect(await readSep40Price(BLEND_TESTNET_MOCK_ORACLE, XLM, net)).toBeNull()
  })

  it('throws when the RPC cannot be reached, rather than answer nothing', async () => {
    answerSimulations(() => new Error('connect ECONNREFUSED'))
    await expect(simulateCall(BLEND_TESTNET_MOCK_ORACLE, 'decimals', [], net)).rejects.toThrow('ECONNREFUSED')
  })

  it('reads the price guard the same way, at its own id unless told another', async () => {
    const asked = answerSimulations()
    expect(await readGuardPrice(TESTNET_XLM_CONTRACT, net)).toEqual({ price: guard.price, timestamp: guard.timestamp })
    expect(asked).toEqual([{ contract: TESTNET_PRICE_GUARD, fn: 'lastprice', args: xlmArgs }])
  })
})
