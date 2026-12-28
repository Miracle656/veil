/** What a swap loses against the market price, by the order books of 26 December 2026. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Keypair, type Asset } from '@stellar/stellar-sdk'

const mockBook = jest.fn()
jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk')
  const orderbook = (selling: Asset, buying: Asset) => ({ limit: (most: number) => ({ call: async () => mockBook(selling.getCode(), buying.getCode(), most) }) })
  return { ...actual, Horizon: { ...actual.Horizon, Server: jest.fn(() => ({ orderbook })) } }
})

import { getAssetIssuer } from '../assets'
import { fairPrice, lossOf } from '../fairPrice'
import type { SwapAsset } from '../swapAssets'
import { parseUnits } from '../yield/units'

const horizonUrl = 'https://horizon.test'
const somebody = Keypair.random().publicKey()
const coin = (code: string): SwapAsset => ({ code, issuer: code === 'XLM' ? null : getAssetIssuer(code, 'mainnet') ?? somebody })
const fair = (from: string, to: string) => fairPrice(horizonUrl, coin(from), coin(to))

/** A price as a fraction, and how much is offered at it: in the second coin by who buys the first, in the first by who sells it. */
type Offer = [n: number, d: number, amount: number]
type Book = [toBuy: Offer[], toSell: Offer[]]
/** The best offers of each book, down to where they are worth some dollars together. */
const THAT_DAY: Record<string, Book> = {
  'USDC/XLM': [[[2000000, 231831, 15.5049489], [1666670, 193193, 17.7134576], [3449959, 400000, 9.3961574], [10000000, 1159493, 999]], [[2500000, 289487, 57.8974]]],
  'USDT0/XLM': [[[83, 10, 20.9999994], [10000000, 1410797, 300]], [[10000000, 1111113, 9.9870307]]],
  'USDY/XLM': [[[50000, 6149, 324.9989226]], [[46300000, 4631043, 25.0056317]]],
  'EURC/XLM': [[[2147483647, 237508768, 6.5598493], [45208513, 5000000, 0.0644303], [2147483647, 240344799, 101.0999612]], [[53507500, 5787207, 27.0392328]]],
  'AQUA/XLM': [[[500000, 305789127, 17.2835559], [1141774, 698386713, 52.6549554]], [[200000, 121580589, 10570.0838241], [329, 200000, 47153.9666262]]],
  'USDT0/USDC': [[[9995503, 10000000, 0.0058185], [20000, 20009, 2.3019136], [5000000, 5008329, 744.8686625]], [[2031048169, 2030797995, 541.5504011]]],
  'USDY/USDC': [[[5746111, 5000000, 91.6905346]], [[1152977, 1000000, 154.5737827]]],
  'EURC/USDC': [[[10670457, 10000000, 1], [1333807, 1250000, 6.498896]], [[5338561, 5000000, 93.7517437]]],
  'AQUA/USDC': [[[26943, 142933687, 989]], [[365271, 1916235970, 5384212.4597769]]],
  'USDY/USDT0': [[], []],
  'EURC/USDT0': [[], []],
  'AQUA/USDT0': [[], [[200000000, 1, 22.2222222], [2000000000, 1, 2.2222222]]],
  'EURC/USDY': [[], []],
  'AQUA/USDY': [[], [[5, 1, 9999.9999718], [50, 1, 1000]]],
  'AQUA/EURC': [[[1, 1250000, 2], [7, 10000000, 0.007205]], [[1, 3125, 0.804375], [1, 3000, 2370], [1, 2200, 659.99978], [9, 1000, 142943.6805667]]],
}

/** The books, by the two coins in either order. Stellar does not answer for those that are not here. */
let books: Record<string, Book>
const clock = Date.now
/** How far the browser's clock is ahead: each test begins a minute after the one before it. */
let ahead = 0

beforeEach(() => {
  books = THAT_DAY
  ahead += 60_000
  jest.spyOn(Date, 'now').mockImplementation(() => clock() + ahead)
  mockBook.mockClear()
  mockBook.mockImplementation((base: string, counter: string, most: number) => {
    const straight = books[`${base}/${counter}`]
    const found = straight ?? books[`${counter}/${base}`]
    if (!found) throw new Error('Service Unavailable')
    // Seen from the other coin, who buys is who sells. What is offered stays what it is.
    const [bids, asks] = straight ? found : [found[1], found[0]].map((side) => side.map(([n, d, amount]): Offer => [d, n, amount]))
    const best = (side: Offer[]) => side.slice(0, most).map(([n, d, amount]) => ({ price_r: { n, d }, price: (n / d).toFixed(7), amount: amount.toFixed(7) }))
    return { bids: best(bids), asks: best(asks) }
  })
})
afterEach(() => jest.restoreAllMocks())

/** What is lost when `pays` of one coin gives `gets` of the other. */
const loss = async (from: string, to: string, pays: string, gets: string) =>
  lossOf(coin(to), parseUnits(pays)!, parseUnits(gets)!, await fair(from, to))

it.each([
  ['XLM', 'USDT0', '10', '1.1594828'],
  ['USDT0', 'XLM', '0.2', '1.7214790'],
  ['XLM', 'USDY', '10', '1.0057633'],
  ['XLM', 'EURC', '10', '1.0860810'],
  ['USDC', 'XLM', '1', '8.62'],
  ['AQUA', 'USDC', '20000', '3.7861972'],
  ['EURC', 'XLM', '5', '46.0134559'],
])('%s to %s, at the price of that day, loses less than half a percent, and nothing is said of it', async (...swap) => {
  const { lost, word, tooMuch } = await loss(...swap)
  expect(lost).toBeLessThan(0.5)
  expect([word, tooMuch]).toEqual([undefined, undefined])
})

it('from 2% on it is said, and above 5% it is too much', async () => {
  const of = (gets: string) => loss('USDC', 'XLM', '100', gets)
  expect((await of('847')).word).toBeUndefined()
  expect(await of('844')).toMatchObject({ word: 'You get 2.20% less than at the market price. A smaller sum may get a better price.' })
  expect(await of('821')).toMatchObject({ word: expect.stringContaining('4.87%') })
  expect((await of('821')).tooMuch).toBe(false)
  expect(await of('819')).toMatchObject({ tooMuch: true, word: 'This price is 5.10% worse than the market price, so Veil does not swap at it. A smaller sum may get a better price.' })
})

it('a sum that is small already is not asked to be smaller', async () => {
  expect((await loss('USDC', 'XLM', '1', '4.3')).word).toBe('This price is 50.18% worse than the market price, so Veil does not swap at it.')
  // What is paid is worth 5.10 and 4.98 dollars.
  expect((await loss('XLM', 'USDC', '44', '4.93')).word).toMatch(/^You get 3\.\d\d% less .* A smaller sum may get a better price\.$/)
  expect((await loss('XLM', 'USDC', '43', '4.82')).word).toMatch(/^You get 3\.\d\d% less than at the market price\.$/)
})

it('an offer of next to nothing does not move the market price, however far off it stands', async () => {
  // A hundredth of a cent: USDY for a fifth less XLM than anybody else wants for it, close to what is paid for one.
  const [toBuy, toSell] = THAT_DAY['USDY/XLM']
  books = { ...THAT_DAY, 'USDY/XLM': [toBuy, [[100000, 12297, 0.0001], ...toSell]] }
  expect(await loss('USDC', 'USDY', '1', '0.867')).toEqual({ lost: expect.closeTo(0.2, 1) })
  expect(await loss('USDY', 'USDC', '1', '0.9')).toMatchObject({ tooMuch: true, word: expect.stringContaining('21.81% worse') })
  // The same in a book that nobody uses, on both sides: it does not hide that a third is missing.
  books = { ...books, 'EURC/USDT0': [[[711, 1000, 0.0001]], [[712, 1000, 0.0001]]] }
  expect(await loss('EURC', 'USDT0', '1', '0.7115')).toMatchObject({ tooMuch: true, word: expect.stringContaining('33.3') })
})

describe('small offers count from where they are worth about five dollars together', () => {
  // The first coin is worth a thousandth of the second. Who buys it gives that one, then a hundredth less. Who sells it wants a hundredth more.
  const lost = async (to: string, first: number, second: number, sold: number) => {
    ;[books, ahead] = [{ [`TINY/${to}`]: [[[1000, 1_000_000, first], [990, 1_000_000, second]], [[1010, 1_000_000, sold]]] }, ahead + 31_000]
    return (await loss('TINY', to, '1000', '0.99')).lost
  }

  it.each([['XLM', 50], ['USDC', 5]])('in %s, of which that is %s, also for a coin that Veil does not know', async (to, enough) => {
    const sold = (enough / 1010) * 1_000_000
    expect(await lost(to, enough / 2, enough / 2, sold + 1)).toBeCloseTo(1, 5)
    expect(await lost(to, enough / 2, enough / 2 - 0.001, sold + 1)).toBeNull()
    expect(await lost(to, enough / 2, enough / 2, sold - 1)).toBeNull()
  })
})

it.each([['8.8', 0], ['9.05', 0], ['9.08', null], ['862', null]])('is not known for a price that is far better: %s XLM for 1 USDC', async (gets, lost) => {
  expect(await loss('USDC', 'XLM', '1', gets)).toEqual({ lost })
})

it('is not known where no way has offers close enough to each other, and that is no reason to refuse', async () => {
  // A swap at the best offer there is. With the two 4% apart it is nearly 2% from the middle, where it begins to be said.
  const read = async (now: typeof books) => {
    ;[books, ahead] = [now, ahead + 31_000]
    return loss('USDC', 'XLM', '1', '8.3333333')
  }
  expect(await read({ 'USDC/XLM': [[[100, 12, 900]], [[1039, 120, 100]]] })).toEqual({ lost: expect.closeTo(1.91, 2) })
  expect(await read({ 'USDC/XLM': [[[100, 12, 900]], [[1041, 120, 100]]] })).toEqual({ lost: null })
  expect(await read({ 'USDC/XLM': [[], [[100, 12, 100]]] })).toEqual({ lost: null })
  expect(await read({})).toEqual({ lost: null })
})

describe('the books', () => {
  it('that can say something are read, each once', async () => {
    const read = async (from: string, to: string) => {
      ahead += 31_000
      mockBook.mockClear()
      await fair(from, to)
      return mockBook.mock.calls.length
    }
    expect([await read('XLM', 'USDC'), await read('XLM', 'USDY'), await read('AQUA', 'USDY')]).toEqual([1, 3, 6])
  })

  it('serve the next sums too, for half a minute', async () => {
    const read = async () => {
      expect(await fair('USDC', 'XLM')).toBeCloseTo(8.63, 2)
      return mockBook.mock.calls.length
    }
    expect([await read(), await read()]).toEqual([1, 1])
    ahead += 31_000
    expect(await read()).toBe(2)
    // The computer's clock is set back by a day.
    ahead -= 86_400_000
    expect(await read()).toBe(3)
    ahead += 86_400_000
  })

  it('that could not be read are asked for again with the next price', async () => {
    books = {}
    expect(await fair('USDC', 'XLM')).toBeNull()
    books = THAT_DAY
    expect(await fair('USDC', 'XLM')).toBeCloseTo(8.63, 2)
  })
})
