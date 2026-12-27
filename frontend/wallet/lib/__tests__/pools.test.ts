/** What the pools screen (/pools) lists, checks, works out and builds: lib/pools. Nothing here touches a network. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { Account, Asset, getLiquidityPoolId, Keypair, Networks, type LiquidityPoolAsset, type Operation, type Transaction, type TransactionBuilder } from '@stellar/stellar-sdk'

import { fetchPrice } from '../fetchPrice'
import { AQUA_MAINNET_ISSUER, BLEND_TEST_USDC_ISSUER, EURC_MAINNET_ISSUER, USDC_MAINNET_ISSUER, USDC_TESTNET_ISSUER } from '../assets'
import type { HorizonLiquidityPoolRecord } from '../lpPositions'
import { NETWORKS } from '../network'
import { EMPTY_ACCOUNT, poolAccountOf, type PoolAccount } from '../pools/account'
import { leastOut, mostIn, pairFor, partOf, priceLimits, priceMoved, putInOutcome, showAmount, showLargeFiat, showShare, takeOutOutcome, withinLimits } from '../pools/amounts'
import { buildPutIn, buildTakeOut } from '../pools/build'
import { closedToDeposits, putInProblem, takeOutProblem, toPutIn, xlmForPutIn, xlmForTakeOut } from '../pools/checks'
import { awayFromMarket, emptyPoolLines, keepHeld, listPools, pairName, poolIdOf, poolOf, poolSizeUsd, readPools, unsizedPools, verifiedPoolIds, verifiedTokens, worthAsking, type Pool, type PoolsRead } from '../pools/list'
import { refusal } from '../pools/refused'
import { forgetSentPoolTx, keepSentPoolTx, poolTxOutcome, sentPoolTx } from '../pools/unconfirmed'
import recorded from './fixtures/pools-mainnet.json'

jest.mock('../fetchPrice', () => ({ fetchPrice: jest.fn(async () => 1) }))

const ONE = 10_000_000n
const stranger = Keypair.random().publicKey()
const XLM = { code: 'XLM', issuer: null }
const USDC = { code: 'USDC', issuer: USDC_MAINNET_ISSUER }
const AQUA = { code: 'AQUA', issuer: AQUA_MAINNET_ISSUER }
const EURC = { code: 'EURC', issuer: EURC_MAINNET_ISSUER }
const ref = ({ code, issuer }: { code: string; issuer: string | null }) => (issuer ? `${code}:${issuer}` : 'native')
type Token = { code: string; issuer: string | null }
const record = (a: Token, b: Token, amountA: string, amountB: string, shares: string): HorizonLiquidityPoolRecord => ({
  id: poolIdOf(a, b), fee_bp: 30, total_shares: shares, reserves: [{ asset: ref(a), amount: amountA }, { asset: ref(b), amount: amountB }],
})
const pool = (...args: Parameters<typeof record>): Pool => poolOf(record(...args), 'mainnet')!

// As mainnet had them on 22 December 2026.
const xlmUsdc = pool(XLM, USDC, '6566860.9671074', '731832.4715599', '1608119.1780468')
const xlmAqua = pool(XLM, AQUA, '452971.7680833', '276081206.6274640', '9102981.0378686')
const aquaUsdc = pool(AQUA, USDC, '72171069.1131829', '13203.8500964', '657194.4808635')
const xlmEurc = pool(XLM, EURC, '3391.1386360', '354.0480779', '927.3165341')
const copies = pool({ code: 'ATLANTIC', issuer: stranger }, { code: 'BLACKROCK', issuer: stranger }, '900000', '900000', '900000')
const fakeUsdc = pool(XLM, { code: 'USDC', issuer: stranger }, '900000', '900000', '900000')
const prices = { XLM: 0.1115, [`USDC:${USDC_MAINNET_ISSUER}`]: 1, [`AQUA:${AQUA_MAINNET_ISSUER}`]: 0.0001812, [`EURC:${EURC_MAINNET_ISSUER}`]: 1.068 }

const inside = (over: Partial<PoolAccount> = {}): PoolAccount => ({
  xlm: 500n * ONE, tokens: { [`USDC:${USDC_MAINNET_ISSUER}`]: 100n * ONE }, lines: [], shares: {}, ...over,
})
const BID = 100_000n

describe('which pools are read and listed', () => {
  it('names the pool of two tokens as the network does, whichever comes first', () => {
    expect(poolIdOf(XLM, USDC)).toBe('a468d41d8e9b8f3c7209651608b74b7db7ac9952dcae0cdf24871d1d9c7b0088')
    expect(poolIdOf(USDC, XLM)).toBe(poolIdOf(XLM, USDC))
  })
  it('asks for each pair of verified tokens on the network, once', () => {
    for (const network of ['mainnet', 'testnet'] as const) {
      const count = verifiedTokens(network).length
      const ids = verifiedPoolIds(network)
      expect(ids).toHaveLength((count * (count - 1)) / 2)
      expect(new Set(ids).size).toBe(ids.length)
    }
    expect(verifiedPoolIds('mainnet')).toContain(poolIdOf(EURC, USDC))
    expect(verifiedTokens('testnet').map((token) => token.issuer)).toEqual([null, USDC_TESTNET_ISSUER, BLEND_TEST_USDC_ISSUER])
  })
  it('knows a token by its issuer on that network, never by its code', () => {
    expect(fakeUsdc.b.token.verified).toBe(false)
    expect(xlmUsdc.b.token.verified).toBe(true)
    // Circle's testnet issuer means nothing on mainnet.
    expect(poolOf(record(XLM, { code: 'USDC', issuer: USDC_TESTNET_ISSUER }, '1', '1', '1'), 'mainnet')!.b.token.verified).toBe(false)
    expect(pool({ code: 'XLM', issuer: stranger }, USDC, '1', '1', '1').a.token.verified).toBe(false)
  })
  it('lists the largest first, and leaves out small ones and copies', () => {
    const shown = listPools([xlmEurc, aquaUsdc, copies, xlmAqua, fakeUsdc, xlmUsdc], prices, [], 'mainnet')
    expect(shown.map(({ pool: { a, b } }) => `${a.token.code}/${b.token.code}`)).toEqual(['XLM/USDC', 'XLM/AQUA', 'AQUA/USDC'])
    expect(shown[0].sizeUsd).toBeCloseTo(6566860.967 * 0.1115 + 731832.47, 0)
  })
  it('lists small ones on testnet, where nothing has a value', () => {
    expect(listPools([xlmEurc], {}, [], 'testnet')).toHaveLength(1)
  })
  it('always lists one somebody is in, only to take out of when a token is not verified', () => {
    const shown = listPools([xlmEurc, fakeUsdc, xlmUsdc], prices, [fakeUsdc.id, xlmEurc.id], 'mainnet')
    expect(shown.map((row) => [row.pool.id, row.takeOutOnly])).toEqual([[xlmUsdc.id, false], [xlmEurc.id, false], [fakeUsdc.id, true]])
    // Its XLM side has a price, but what it is worth as a whole is not said.
    expect(shown[2].sizeUsd).toBeNull()
  })
  it('sizes a pool by one half when only that has a price, and not at all without one', () => {
    expect(poolSizeUsd(xlmUsdc, { [`USDC:${USDC_MAINNET_ISSUER}`]: 1 })).toBeCloseTo(2 * 731832.4715599, 2)
    expect(poolSizeUsd(copies, { [copies.a.token.key]: 5 })).toBeNull()
  })
  it('names those left out only because no price was read, not the small ones or the copies', () => {
    const pools = [xlmUsdc, xlmAqua, xlmEurc, copies]
    expect(unsizedPools(pools, prices, [], 'mainnet')).toEqual([])
    const missed = { ...prices, XLM: null, [xlmAqua.b.token.key]: null }
    expect(unsizedPools(pools, missed, [], 'mainnet')).toEqual([xlmAqua])
    // One somebody is in is listed all the same, and so is every one on testnet.
    expect(unsizedPools(pools, missed, [xlmAqua.id], 'mainnet')).toEqual([])
    expect(unsizedPools(pools, missed, [], 'testnet')).toEqual([])
  })
  it('gives a price its time after the pools have answered, not while they are asked', async () => {
    const real = globalThis.fetch
    const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))
    jest.useFakeTimers()
    try {
      globalThis.fetch = jest.fn(() => after(3_000, { status: 200, ok: true, json: async () => record(XLM, USDC, '10', '1', '3') })) as unknown as typeof fetch
      jest.mocked(fetchPrice).mockImplementation((code) => after(code === 'XLM' ? 5_000 : 60_000, 2))
      const reading = readPools([xlmUsdc.id], NETWORKS.mainnet)
      await jest.advanceTimersByTimeAsync(7_100)
      expect((await reading).prices).toEqual({ XLM: 2, [xlmUsdc.b.token.key]: null })
    } finally {
      jest.mocked(fetchPrice).mockImplementation(async () => 1)
      jest.useRealTimers()
      globalThis.fetch = real
    }
  })
  it('asks once more for a price that was missed while the pools were asked for', async () => {
    const real = globalThis.fetch
    globalThis.fetch = jest.fn(async () => ({ status: 200, ok: true, json: async () => record(XLM, USDC, '10', '1', '3') })) as unknown as typeof fetch
    const asked: string[] = []
    jest.mocked(fetchPrice).mockImplementation(async (code) => (asked.push(code), code === 'XLM' && asked.length < 3 ? null : 3))
    try {
      expect((await readPools([xlmUsdc.id], NETWORKS.mainnet)).prices).toEqual({ XLM: 3, [xlmUsdc.b.token.key]: 3 })
      expect(asked).toEqual(['XLM', 'USDC', 'XLM'])
    } finally {
      jest.mocked(fetchPrice).mockImplementation(async () => 1)
      globalThis.fetch = real
    }
  })
  it('leaves one of a browser’s six connections free while it asks for the pools', async () => {
    const real = globalThis.fetch
    let [open, most] = [0, 0]
    globalThis.fetch = jest.fn(async () => {
      most = Math.max(most, ++open)
      await new Promise((resolve) => setTimeout(resolve, 1))
      open -= 1
      return { status: 404, ok: false }
    }) as unknown as typeof fetch
    try {
      const ids = verifiedPoolIds('mainnet')
      expect(Object.keys((await readPools(ids, NETWORKS.mainnet)).answers)).toHaveLength(ids.length)
      expect(most).toBe(5)
    } finally {
      globalThis.fetch = real
    }
  })
  it('says the pools were not read when none answered, and keeps each answer when some did', async () => {
    const real = globalThis.fetch
    globalThis.fetch = jest.fn(async () => ({ status: 503, ok: false })) as unknown as typeof fetch
    await expect(readPools([xlmUsdc.id, xlmAqua.id], NETWORKS.mainnet)).rejects.toThrow('could not be read')
    globalThis.fetch = jest.fn(async (url: string) =>
      url.endsWith(xlmUsdc.id)
        ? { status: 200, ok: true, json: async () => record(XLM, USDC, '10', '1', '3') }
        : { status: 503, ok: false }) as unknown as typeof fetch
    const read = await readPools([xlmUsdc.id, xlmAqua.id], NETWORKS.mainnet)
    expect([read.answers[xlmUsdc.id].status, read.answers[xlmAqua.id].status]).toEqual(['ok', 'error'])
    globalThis.fetch = real
  })
  it('asks once more for a pool that did not answer, and never after Horizon says it is asked too often', async () => {
    const real = globalThis.fetch
    const asked: string[] = []
    globalThis.fetch = jest.fn(async (url: string) => {
      asked.push(url.endsWith(xlmUsdc.id) ? 'XLM and USDC' : 'XLM and AQUA')
      if (!url.endsWith(xlmUsdc.id)) return { status: 429, ok: false }
      return asked.length < 3 ? { status: 503, ok: false } : { status: 200, ok: true, json: async () => record(XLM, USDC, '10', '1', '3') }
    }) as unknown as typeof fetch
    try {
      const { answers } = await readPools([xlmUsdc.id, xlmAqua.id], NETWORKS.mainnet)
      expect([answers[xlmUsdc.id].status, answers[xlmAqua.id].status]).toEqual(['ok', 'error'])
      expect(asked).toEqual(['XLM and USDC', 'XLM and AQUA', 'XLM and USDC'])
    } finally {
      globalThis.fetch = real
    }
  })
})

describe('which pools are read again', () => {
  const at = Date.UTC(2026, 11, 22, 14, 5)
  const first: PoolsRead = {
    answers: {
      [xlmUsdc.id]: { status: 'ok', at, record: record(XLM, USDC, '6566860', '731832', '1608119') },
      [xlmEurc.id]: { status: 'ok', at, record: record(XLM, EURC, '3391', '354', '927') },
      [xlmAqua.id]: { status: 'error', at },
      [aquaUsdc.id]: { status: 'not_found', at },
    },
    prices,
  }
  it('are those on the list, those that did not answer and those left out for want of a price', () => {
    expect(worthAsking(first, 'mainnet')).toEqual([xlmUsdc.id, xlmAqua.id])
    // Small it is by its price only: without one, nobody knows.
    expect(worthAsking({ ...first, prices: { [xlmUsdc.b.token.key]: 1 } }, 'mainnet')).toEqual([xlmUsdc.id, xlmEurc.id, xlmAqua.id])
  })
  it('stay as they were read before when somebody is in them and they do not answer, with the time of that', () => {
    const silent: PoolsRead = { answers: { [xlmUsdc.id]: { status: 'error', at: at + 60_000 }, [xlmEurc.id]: { status: 'error', at: at + 60_000 }, [aquaUsdc.id]: { status: 'error', at: at + 60_000 } }, prices: {} }
    const now = keepHeld(silent, first, [xlmUsdc.id, aquaUsdc.id])
    expect(now.answers[xlmUsdc.id]).toEqual({ ...first.answers[xlmUsdc.id], old: true })
    // Nobody here is in the second, and nothing is known of the third.
    expect([now.answers[xlmEurc.id].status, now.answers[aquaUsdc.id].status]).toEqual(['error', 'error'])
    // It says the same time however often it does not answer, and what it says itself comes first.
    expect(keepHeld(silent, now, [xlmUsdc.id]).answers[xlmUsdc.id]).toEqual(now.answers[xlmUsdc.id])
    expect(keepHeld(first, now, [xlmUsdc.id])).toEqual(first)
    expect(keepHeld(silent, undefined, [xlmUsdc.id])).toEqual(silent)
  })
  it('know when each was read', async () => {
    const real = globalThis.fetch
    const clock = jest.spyOn(Date, 'now').mockReturnValue(at)
    globalThis.fetch = jest.fn(async () => ({ status: 200, ok: true, json: async () => record(XLM, USDC, '10', '1', '3') })) as unknown as typeof fetch
    try {
      expect((await readPools([xlmUsdc.id], NETWORKS.mainnet)).answers[xlmUsdc.id].at).toBe(at)
    } finally {
      clock.mockRestore()
      globalThis.fetch = real
    }
  })
})

describe('the amounts', () => {
  it('follows from either side at the price of the pool', () => {
    const fromA = pairFor(xlmUsdc, 'a', 40n * ONE)
    expect(Number(fromA.b) / 1e7).toBeCloseTo((40 * 731832.4715599) / 6566860.9671074, 3)
    expect(fromA.b % 1_000n).toBe(0n)
    const fromB = pairFor(xlmUsdc, 'b', fromA.b)
    expect(Number(fromB.a) / 1e7).toBeCloseTo(40, 2)
  })
  it('takes no more than asked, and gives shares for the scarcer side', () => {
    for (const of of [xlmUsdc, xlmAqua, aquaUsdc, xlmEurc]) {
      for (const units of [ONE / 100n, ONE, 12_345_678_901n]) {
        const most = pairFor(of, 'a', units)
        const did = putInOutcome(of, most)
        expect(did.a <= most.a && did.b <= most.b).toBe(true)
        expect(did.shares > 0n).toBe(true)
      }
    }
  })
  it('never rounds the second amount above what there is of it', () => {
    for (const of of [xlmUsdc, aquaUsdc]) {
      for (let shares = 12_345_678n; shares < 90_000_000_000n; shares = shares * 3n + 7n) {
        // Both in almost exactly the pool's ratio, as after taking everything out.
        const have = takeOutOutcome(of, shares)
        const most = mostIn(of, have)!
        const side = most.a === have.a ? 'a' : 'b'
        const pair = pairFor(of, side, most[side], have)
        expect(pair.a <= have.a && pair.b <= have.b).toBe(true)
        expect(withinLimits(putInOutcome(of, pair), priceLimits(of))).toBe(true)
      }
    }
    // One that is truly too much still says how much it needs.
    expect(pairFor(xlmUsdc, 'a', 40n * ONE, { a: 40n * ONE, b: ONE })).toEqual(pairFor(xlmUsdc, 'a', 40n * ONE))
  })
  it('puts in all of the scarcer token at most', () => {
    expect(mostIn(xlmUsdc, { a: 1000n * ONE, b: 5n * ONE })!.b).toBe(5n * ONE)
    expect(mostIn(xlmUsdc, { a: 10n * ONE, b: 500n * ONE })!.a).toBe(10n * ONE)
    expect(mostIn(xlmUsdc, { a: 0n, b: 5n * ONE })).toBeNull()
  })
  it('gives back what the shares are worth, rounded down, and no less than 99.5% of it', () => {
    const all = takeOutOutcome(xlmUsdc, xlmUsdc.totalShares)
    expect(all).toEqual({ a: xlmUsdc.a.reserve, b: xlmUsdc.b.reserve })
    expect(leastOut({ a: 1000n, b: 999n })).toEqual({ a: 995n, b: 994n })
    // What went in never comes out as more.
    const most = pairFor(xlmUsdc, 'a', 40n * ONE)
    expect(takeOutOutcome(xlmUsdc, putInOutcome(xlmUsdc, most).shares).a <= most.a).toBe(true)
  })
  it('are what the ledger took and gave, to the last unit, in ten real transactions', () => {
    const units = <T extends Record<string, string>>(of: T) => Object.fromEntries(Object.entries(of).map(([name, text]) => [name, BigInt(text)])) as Record<keyof T, bigint>
    const holding = (before: { a: string; b: string; shares: string }): Pool => {
      const { a, b, shares } = units(before)
      return { ...xlmUsdc, a: { ...xlmUsdc.a, reserve: a }, b: { ...xlmUsdc.b, reserve: b }, totalShares: shares }
    }
    expect([recorded.in.length, recorded.out.length]).toEqual([6, 4])
    for (const { before, most, took } of recorded.in) expect(putInOutcome(holding(before), units(most))).toEqual(units(took))
    for (const { before, shares, gave } of recorded.out) expect(takeOutOutcome(holding(before), BigInt(shares))).toEqual(units(gave))
  })
  it('reads a part in percent, and all of it to the last share', () => {
    expect(partOf(1_000_000_001n, '100')).toBe(1_000_000_001n)
    expect(partOf(1_000n, '50')).toBe(500n)
    expect(partOf(1_000n, '12.5')).toBe(125n)
    for (const typed of ['', '0', '101', '-5', 'half']) expect(partOf(1_000n, typed)).toBeNull()
  })
  it('knows when the price moved more than a transaction allows', () => {
    const now = (by: number) => ({ ...xlmUsdc, b: { ...xlmUsdc.b, reserve: BigInt(Math.round(Number(xlmUsdc.b.reserve) * by)) } })
    expect(priceMoved(xlmUsdc, now(1.004))).toBe(false)
    expect(priceMoved(xlmUsdc, now(1.006))).toBe(true)
    expect(priceMoved(xlmUsdc, now(0.99))).toBe(true)
  })
  it('writes figures to be read', () => {
    expect([12_045_678_901n, 46_912_345n, 1_234_567n, 10_000_000n, 1_000_000n, 12_000n, 7n, 0n].map(showAmount)).toEqual(['1,204.56', '4.69', '0.12', '1.00', '0.10', '0.0012', '0.0000007', '0'])
    expect([0.5, 0.012, 0.000372, 0.0000001, 0].map(showShare)).toEqual(['50.00%', '1.20%', '0.037%', 'less than 0.0001%', '0%'])
    expect(showLargeFiat(1_464_000, 'USD', 1)).toBe('$1.46M')
  })
})

describe('what stops money going in', () => {
  it('nothing, at the market price', () => {
    expect(awayFromMarket(xlmUsdc, prices)!).toBeLessThan(0.02)
    expect(closedToDeposits(xlmUsdc, prices, 'mainnet')).toBeNull()
  })
  it('a price more than 2% away, on either side', () => {
    for (const by of [1.025, 0.975]) expect(closedToDeposits(xlmUsdc, { ...prices, XLM: 0.11144 * by }, 'mainnet')).toMatch(/away from the market/)
    for (const by of [1.015, 0.985]) expect(closedToDeposits(xlmUsdc, { ...prices, XLM: 0.11144 * by }, 'mainnet')).toBeNull()
  })
  it('no market price on testnet, where pools follow no market', () => {
    const token = (issuer: string) => ({ code: 'USDC', issuer })
    const test = poolOf(record(XLM, token(USDC_TESTNET_ISSUER), '1000', '9000', '3000'), 'testnet')!
    for (const known of [{ XLM: 0.11, [test.b.token.key]: 1 }, {}]) expect(closedToDeposits(test, known, 'testnet')).toBeNull()
    expect(closedToDeposits(poolOf(record(XLM, token(stranger), '1000', '9000', '3000'), 'testnet')!, {}, 'testnet')).toMatch(/has not verified USDC/)
  })
  it('says how far away the price is, and not that all of it would be lost', () => {
    const said = closedToDeposits(xlmUsdc, { ...prices, XLM: 0.11144 * 1.087 }, 'mainnet')
    expect(said).toMatch(/^This pool’s price is 8\.\d% away from the market\. Part of any money put in now would go to the next trader/)
    expect(said).not.toMatch(/lose that difference/)
  })
  it('a market price that could not be read', () => {
    expect(closedToDeposits(xlmUsdc, { ...prices, XLM: null }, 'mainnet')).toMatch(/could not be read/)
  })
  it('a token Veil has not verified, by its issuer', () => {
    expect(closedToDeposits(fakeUsdc, prices, 'mainnet')).toMatch(new RegExp(`USDC, from ${stranger.slice(0, 4)}…`))
  })
  it('too little of either token', () => {
    const most = pairFor(xlmUsdc, 'b', 101n * ONE)
    expect(putInProblem(xlmUsdc, most, inside({ xlm: 5000n * ONE }), BID)).toBe('Not enough USDC. This needs 101, and your spending account has 100.')
    expect(putInProblem(xlmUsdc, pairFor(xlmUsdc, 'a', 501n * ONE), inside(), BID)).toMatch(/^Not enough XLM/)
    expect(putInProblem(xlmUsdc, most, inside({ xlm: 5000n * ONE, tokens: {} }), BID)).toBe('Your spending account has no USDC. This needs 101.')
  })
  it('too little XLM is said first, with what goes in and what stays beside it in one sum', () => {
    const said = (of: Pool, most: Parameters<typeof putInProblem>[1], over: Partial<PoolAccount>) => putInProblem(of, most, inside(over), BID)
    const one = pairFor(xlmUsdc, 'a', ONE)
    // No USDC either: whoever gets that first would find out only then that the XLM is not enough.
    expect(said(xlmUsdc, one, { xlm: 6_000_000n, tokens: {} })).toBe(
      'Not enough XLM. This needs 2.55: 1 to put in, 1.5 that the network locks, and 0.05 for network fees, now and when you take it out. Your spending account has 0.6 free.',
    )
    expect(said(xlmUsdc, one, { xlm: 6_000_000n })).toBe(
      'Not enough XLM. This needs 2.04: 1 to put in, 1 that the network locks, and 0.04 for network fees, now and when you take it out. Your spending account has 0.6 free.',
    )
    // Enough for either part alone is not enough for both.
    expect(said(xlmUsdc, one, { xlm: 20_399_999n })).toMatch(/^Not enough XLM\. This needs 2\.04: .* has 2\.0399999 free\.$/)
    expect(said(xlmUsdc, one, { xlm: 20_400_000n })).toBeNull()
    // In the pool already, nothing more is locked; and with no XLM in the pair, none goes in.
    expect(said(xlmUsdc, one, { xlm: ONE, lines: [xlmUsdc.id] })).toMatch(/This needs 1\.03: 1 to put in, and 0\.03 for network fees, now/)
    const both = { [aquaUsdc.a.token.key]: 9n * ONE, [aquaUsdc.b.token.key]: 9n * ONE }
    expect(said(aquaUsdc, { a: ONE, b: ONE }, { xlm: 0n, tokens: both })).toMatch(/This needs 1\.04: 1 that the network locks, and 0\.04 for network fees, now/)
    expect(said(aquaUsdc, { a: ONE, b: ONE }, { xlm: 0n, tokens: both, lines: [aquaUsdc.id] })).toBe(
      'Not enough XLM. This needs 0.03 for network fees, now and when you take it out. Your spending account has 0 free.',
    )
  })
  it('too little XLM for the fees and what a first deposit locks', () => {
    // Shares take a line that counts twice, and each new token one of its own.
    // Beside them stay two fees: taking everything out again also closes the pool's line.
    expect(xlmForPutIn(xlmUsdc, inside(), BID)).toEqual({ fee: 200_000n, locks: ONE, beside: ONE + 400_000n })
    expect(xlmForPutIn(xlmUsdc, inside({ lines: [xlmUsdc.id] }), BID)).toEqual({ fee: 100_000n, locks: 0n, beside: 300_000n })
    expect(xlmForPutIn(xlmAqua, inside(), BID)).toEqual({ fee: 300_000n, locks: ONE + ONE / 2n, beside: ONE + ONE / 2n + 500_000n })
    const most = pairFor(xlmUsdc, 'a', 10n * ONE)
    expect(putInProblem(xlmUsdc, most, inside({ xlm: most.a + ONE + 399_999n }), BID)).toMatch(/needs 11\.04: 10 to put in, 1 that the network locks/)
    expect(putInProblem(xlmUsdc, most, inside({ xlm: most.a + ONE + 400_000n }), BID)).toBeNull()
  })
  it('never offers more than would pass', () => {
    const account = inside()
    const most = mostIn(xlmUsdc, toPutIn(xlmUsdc, account, BID))!
    expect(putInProblem(xlmUsdc, most, account, BID)).toBeNull()
    expect(toPutIn(xlmUsdc, inside({ xlm: ONE }), BID).a).toBe(0n)
  })
  it('an amount too small for the network to give shares for', () => {
    expect(putInProblem(xlmUsdc, { a: 1n, b: 1n }, inside(), BID)).toMatch(/too little/)
  })
  it('nothing about a price stops money coming out, only shares and the fee do', () => {
    const mine = inside({ shares: { [xlmUsdc.id]: 5n * ONE } })
    const out = (shares: bigint, account = mine) => takeOutProblem(shares, takeOutOutcome(xlmUsdc, shares), account, xlmUsdc.id, BID)
    expect(out(5n * ONE)).toBeNull()
    expect(out(5n * ONE + 1n)).toMatch(/more than you have/)
    expect(out(5n * ONE, { ...mine, xlm: 99_999n })).toMatch(/needs 0\.01 XLM free/)
    expect(out(5n * ONE, { ...mine, xlm: 100_000n })).toBeNull()
    expect(out(ONE, EMPTY_ACCOUNT)).toMatch(/nothing in this pool/)
  })
  it('a part that gives back nothing of one token stays in, but never all of it: the 1 XLM comes back with it', () => {
    const steep: Pool = { ...xlmUsdc, b: { ...xlmUsdc.b, reserve: 1_000n } }
    const all = steep.totalShares / 1_001n
    const out = (shares: bigint) => takeOutProblem(shares, takeOutOutcome(steep, shares), inside({ shares: { [steep.id]: all } }), steep.id, BID)
    expect(takeOutOutcome(steep, all).b).toBe(0n)
    expect(out(all)).toBeNull()
    expect(out(all - 1n)).toBe('That is too little to take out.')
  })
})

describe('the 1 XLM that a pool locks', () => {
  const cost = (shares: bigint, xlm = 500n * ONE) => xlmForTakeOut(shares, inside({ xlm, lines: [xlmUsdc.id], shares: { [xlmUsdc.id]: 5n * ONE } }), xlmUsdc.id, BID)
  it('comes back with the last of the shares, for a second fee', () => {
    expect(cost(5n * ONE)).toEqual({ fee: 200_000n, closes: true, lock: 'The 1 XLM locked for this pool comes back too.' })
    expect(cost(5n * ONE, 200_000n).closes).toBe(true)
  })
  it('stays where it is while a part stays in, and nothing is said of it', () => {
    expect(cost(5n * ONE - 1n)).toEqual({ fee: 100_000n, closes: false, lock: null })
  })
  it('stays when there is no XLM for the second fee, and the reason is said', () => {
    expect(cost(5n * ONE, 199_999n)).toEqual({
      fee: 100_000n,
      closes: false,
      lock: 'The 1 XLM locked for this pool stays locked. To get it back too, your spending account needs 0.02 XLM free for the network fees, and it has 0.0199999. Send it some XLM first.',
    })
  })
})

it('reads an account: what offers and reserves hold back, its lines and its shares', () => {
  const account = poolAccountOf({
    subentry_count: 5,
    balances: [
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_MAINNET_ISSUER, balance: '30.0000000', selling_liabilities: '10.0000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: xlmUsdc.id, balance: '7.5000000' },
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: xlmAqua.id, balance: '0.0000000' },
      { asset_type: 'native', balance: '10.0000000' },
    ] as never,
  })
  expect(account).toEqual({ xlm: 65_000_000n, tokens: { [`USDC:${USDC_MAINNET_ISSUER}`]: 20n * ONE }, lines: [xlmUsdc.id, xlmAqua.id], shares: { [xlmUsdc.id]: 75_000_000n } })
})

describe('lines of pools with nothing in them', () => {
  const poolLine = (of: Pool, balance = '0.0000000') => ({ asset_type: 'liquidity_pool_shares', liquidity_pool_id: of.id, balance })
  const coin = ({ code, issuer }: Token) => ({ asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer!, balance: '0.0000000' })
  const balances = [coin(USDC), coin(AQUA), coin(EURC), poolLine(xlmUsdc), poolLine(aquaUsdc), poolLine(xlmAqua, '0.0000001'), { asset_type: 'native', balance: '9.0000000' }]
  const ids = (lines: LiquidityPoolAsset[]) => lines.map((line) => getLiquidityPoolId('constant_product', line.getLiquidityPoolParameters()).toString('hex')).sort()
  it('are found by the account’s own coins, for Horizon gives only the pool’s id', () => {
    expect(ids(emptyPoolLines(balances))).toEqual([xlmUsdc.id, aquaUsdc.id].sort())
    expect(emptyPoolLines([coin(USDC), { asset_type: 'native', balance: '9.0000000' }])).toEqual([])
  })
  it('are only those that use a coin, when it is named', () => {
    expect(ids(emptyPoolLines(balances, AQUA))).toEqual([aquaUsdc.id])
    expect(ids(emptyPoolLines(balances, USDC))).toEqual([xlmUsdc.id, aquaUsdc.id].sort())
    expect(emptyPoolLines(balances, EURC)).toEqual([])
    // The same code from somebody else is another coin.
    expect(emptyPoolLines(balances, { code: 'AQUA', issuer: stranger })).toEqual([])
  })
})

describe('the two transactions', () => {
  const me = Keypair.random().publicKey()
  const from = () => ({ source: new Account(me, '7'), networkPassphrase: Networks.PUBLIC, bid: String(BID) })
  // lib/pools/send.ts sets the deadline, by the network's clock.
  const built = (tx: TransactionBuilder) => tx.setTimeout(90).build()
  const limitsOf = (tx: Transaction) => {
    const ops = tx.toEnvelope().v1().tx().operations()
    const op = ops[ops.length - 1].body().liquidityPoolDepositOp()
    const value = (price: { n: () => number; d: () => number }) => price.n() / price.d()
    return { min: value(op.minPrice()), max: value(op.maxPrice()) }
  }

  it('puts in with one operation when the account has its lines', () => {
    const most = pairFor(xlmUsdc, 'a', 40n * ONE)
    const tx = built(buildPutIn(from(), xlmUsdc, most, inside({ lines: [xlmUsdc.id] })))
    expect(tx.operations).toHaveLength(1)
    const op = tx.operations[0] as Operation.LiquidityPoolDeposit
    expect(op).toMatchObject({ type: 'liquidityPoolDeposit', liquidityPoolId: xlmUsdc.id, maxAmountA: '40.0000000' })
    expect(Number(op.maxAmountB) * 1e7).toBeCloseTo(Number(most.b), 0)
    expect(tx.fee).toBe('100000')
  })
  it('opens the lines that are missing first, the pool’s own last', () => {
    const tx = built(buildPutIn(from(), xlmAqua, pairFor(xlmAqua, 'a', ONE), inside()))
    expect(tx.operations.map((op) => op.type)).toEqual(['changeTrust', 'changeTrust', 'liquidityPoolDeposit'])
    expect((tx.operations[0] as Operation.ChangeTrust).line).toEqual(new Asset('AQUA', AQUA_MAINNET_ISSUER))
    expect((tx.operations[1] as Operation.ChangeTrust).line).toMatchObject({ fee: 30, assetA: Asset.native() })
    expect(tx.fee).toBe('300000')
  })
  it('sets the limits as the network checks them: the first amount divided by the second', () => {
    for (const of of [xlmUsdc, xlmAqua, aquaUsdc, xlmEurc]) {
      const most = pairFor(of, 'a', 25n * ONE)
      const limits = limitsOf(built(buildPutIn(from(), of, most, inside())))
      const did = putInOutcome(of, most)
      expect(withinLimits(did, limits)).toBe(true)
      expect(limits.min / (Number(of.a.reserve) / Number(of.b.reserve))).toBeCloseTo(0.995, 4)
      expect(limits.max / (Number(of.a.reserve) / Number(of.b.reserve))).toBeCloseTo(1.005, 4)
      // The other way round it would be refused.
      expect(withinLimits({ a: did.b, b: did.a }, limits)).toBe(false)
      expect(withinLimits({ a: (did.a * 101n) / 100n, b: did.b }, limits)).toBe(false)
      expect(withinLimits({ a: (did.a * 99n) / 100n, b: did.b }, limits)).toBe(false)
    }
    expect(priceLimits(xlmUsdc).min).toBeCloseTo(8.9731 * 0.995, 3)
  })
  it('takes out the shares, for at least 99.5% of what they give', () => {
    const tx = built(buildTakeOut(from(), xlmUsdc, 5n * ONE, false))
    expect(tx.operations).toHaveLength(1)
    const least = leastOut(takeOutOutcome(xlmUsdc, 5n * ONE))
    const op = tx.operations[0] as Operation.LiquidityPoolWithdraw
    expect(op).toMatchObject({ type: 'liquidityPoolWithdraw', liquidityPoolId: xlmUsdc.id, amount: '5.0000000' })
    expect([op.minAmountA, op.minAmountB].map((amount) => BigInt(amount.replace('.', '')))).toEqual([least.a, least.b])
  })
  it('closes the pool’s line after the last of the shares, which the network allows only when it is empty', () => {
    const tx = built(buildTakeOut(from(), xlmAqua, 5n * ONE, true))
    expect(tx.operations.map((op) => op.type)).toEqual(['liquidityPoolWithdraw', 'changeTrust'])
    const { line, limit } = tx.operations[1] as Operation.ChangeTrust
    expect(getLiquidityPoolId('constant_product', (line as LiquidityPoolAsset).getLiquidityPoolParameters()).toString('hex')).toBe(xlmAqua.id)
    expect(Number(limit)).toBe(0)
    expect(tx.fee).toBe('200000')
  })
})

describe('what the network answers', () => {
  const said = (status: number, data: unknown) => Object.assign(new Error('Request failed'), { response: { status, data } })
  const codes = (transaction: string, ...operations: string[]) => ({ status: 400, extras: { result_codes: { transaction, operations } } })
  it('puts its codes into sentences', () => {
    expect(refusal(said(400, codes('tx_failed', 'op_success', 'op_bad_price')))).toMatch(/price moved .* nothing was put in/)
    expect(refusal(said(400, codes('tx_failed', 'op_under_minimum')))).toMatch(/nothing was taken out/)
    expect(refusal(said(400, codes('tx_too_late')))).toMatch(/expired/)
    // The SDK also throws the document itself as the response.
    expect(refusal({ response: codes('tx_failed', 'op_low_reserve') })).toMatch(/not have enough XLM/)
  })
  it('knows a turned away transaction from one with no answer', () => {
    expect(refusal(said(429, {}))).toMatch(/nothing was sent/)
    for (const err of [new Error('Network Error'), said(504, { status: 504 }), said(503, {}), said(408, {}), undefined]) expect(refusal(err)).toBeNull()
  })
})

describe('a transaction the network has not answered for', () => {
  const hash = 'ab'.repeat(32)
  const now = Math.floor(Date.now() / 1000)
  const sent = { hash, validUntil: now + 80, what: 'put-in' as const, pool: 'XLM and USDC' }
  const store = new Map<string, string>()
  beforeAll(() => {
    if (typeof localStorage === 'undefined') Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } })
  })
  it('is kept for its account and network, and let go by its hash only', () => {
    keepSentPoolTx(stranger, sent, 'mainnet')
    expect(sentPoolTx(stranger, 'mainnet')).toEqual(sent)
    expect(sentPoolTx(stranger, 'testnet')).toBeNull()
    forgetSentPoolTx(stranger, 'cd'.repeat(32), 'mainnet')
    expect(sentPoolTx(stranger, 'mainnet')).not.toBeNull()
    forgetSentPoolTx(stranger, hash, 'mainnet')
    expect(sentPoolTx(stranger, 'mainnet')).toBeNull()
  })
  const outcome = async (closed: number, found: { status: number; successful?: boolean } | 'down', validUntil = now) => {
    const real = globalThis.fetch
    if (!('timeout' in AbortSignal)) Object.assign(AbortSignal, { timeout: () => undefined })
    globalThis.fetch = jest.fn(async (url: string) => {
      if (url.includes('/ledgers')) return { ok: true, json: async () => ({ _embedded: { records: [{ closed_at: new Date(closed * 1000).toISOString() }] } }) }
      if (found === 'down') throw new Error('offline')
      return { ok: found.status === 200, status: found.status, json: async () => ({ successful: found.successful }) }
    }) as unknown as typeof fetch
    try {
      return await poolTxOutcome({ hash, validUntil }, NETWORKS.mainnet)
    } finally {
      globalThis.fetch = real
    }
  }
  it('is settled by the network’s own clock', async () => {
    expect(await outcome(now, { status: 200, successful: true })).toBe('went-through')
    expect(await outcome(now, { status: 200, successful: false })).toBe('did-not')
    expect(await outcome(now - 5, { status: 404 })).toBe('not-yet')
    expect(await outcome(now + 20, { status: 404 })).toBe('not-yet')
    expect(await outcome(now + 31, { status: 404 })).toBe('did-not')
    expect(await outcome(now + 99, 'down')).toBe('unknown')
    expect(await outcome(now + 99, { status: 503 })).toBe('unknown')
  })
})

it('names a pool by its tokens', () => {
  expect(pairName(xlmUsdc)).toBe('XLM and USDC')
})
