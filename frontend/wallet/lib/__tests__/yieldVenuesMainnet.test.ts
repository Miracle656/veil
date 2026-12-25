/**
 * @jest-environment node
 *
 * The places the yield screen shows on mainnet, from what Blend's two Fixed
 * pools answered on 22 December 2026: what each pays, what is really free, and
 * who sees Fixed V2.
 */
const mockPools = new Map<string, unknown>()
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {
    load: async () => {
      throw new Error('Not a Blend v1 pool.')
    },
  },
  PoolV2: {
    load: async (_network: unknown, id: string) => {
      const pool = mockPools.get(id)
      if (!pool) throw new Error('did not answer')
      return pool
    },
  },
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 0, Withdraw: 1 },
}))
jest.mock('../network', () => {
  const real = jest.requireActual('../network')
  return { ...real, getNetwork: () => real.NETWORKS.mainnet, getNetworkName: () => 'mainnet' }
})
const mockBalance = jest.fn()
jest.mock('../yield/units', () => ({ ...jest.requireActual('../yield/units'), tokenBalance: (...args: unknown[]) => mockBalance(...args) }))

import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC } from '../yield/mainnet'
import { betterRate, rateNote, readYieldGroup, takeOutNow } from '../yield/venues'
import { takesDeposits } from '../../components/yield/ui'

/** `get_reserve` of each pool's USDC, read at ledger 66126152, as totals; and the USDC each pool's contract held. */
const V21 = { supplied: 137_203_289_393_861n, borrowed: 118_246_044_665_045n, holds: 18_958_156_600_712n }
const V2 = { supplied: 98_026_538_555_430n, borrowed: 211_746_735_617n, holds: 99_898_983_598_886n }

function pool(id: string, status: number, { supplied, borrowed }: typeof V21, rate: number, held: bigint | Error) {
  const reserve = {
    estSupplyApy: rate,
    totalSupply: () => supplied,
    totalLiabilities: () => borrowed,
    getUtilizationFloat: () => Number(borrowed) / Number(supplied),
  }
  return {
    id,
    metadata: { status },
    reserves: new Map([[MAINNET_USDC.contract, reserve]]),
    loadUser: async () => {
      if (held instanceof Error) throw held
      return { getSupply: () => held }
    },
  }
}

const show = (mine: { v21?: bigint; v2?: bigint | Error } = {}, status = 0) => {
  mockPools.set(BLEND_FIXED_V21.id, pool(BLEND_FIXED_V21.id, status, V21, 0.0502, mine.v21 ?? 0n))
  mockPools.set(BLEND_FIXED_V2.id, pool(BLEND_FIXED_V2.id, 3, V2, 0.00001, mine.v2 ?? 0n))
}

beforeEach(() => {
  mockPools.clear()
  mockBalance.mockReset().mockImplementation(async (_token: string, id: string) => (id === BLEND_FIXED_V21.id ? V21.holds : V2.holds))
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

it('is Fixed v2.1 alone for someone with nothing in Fixed V2, in Circle’s USDC, with nothing greyed', async () => {
  show()
  const group = await readYieldGroup('GME')
  expect(group.venues.map((venue) => venue.id)).toEqual([BLEND_FIXED_V21.id])
  expect(group).toMatchObject({ label: 'USDC', asset: MAINNET_USDC.contract, greyed: [] })
  expect((await readYieldGroup(null)).venues.map((venue) => venue.id)).toEqual([BLEND_FIXED_V21.id])
})

it('adds Fixed V2 for someone who has money there, to take out of and never to put into', async () => {
  show({ v2: 50_000_000n })
  const { venues } = await readYieldGroup('GME')
  expect(venues.map((venue) => [venue.id, venue.takeOutOnly === true, takesDeposits(venue)])).toEqual([
    [BLEND_FIXED_V21.id, false, true],
    [BLEND_FIXED_V2.id, true, false],
  ])
  expect(betterRate(venues, BLEND_FIXED_V2.id)?.to.id).toBe(BLEND_FIXED_V21.id)
})

it('shows Fixed V2 as unread, not as empty, when it does not answer', async () => {
  show({ v2: new Error('network') })
  expect((await readYieldGroup('GME')).venues[1]).toMatchObject({ id: BLEND_FIXED_V2.id, figures: null, takeOutOnly: true })
  mockPools.delete(BLEND_FIXED_V2.id)
  expect((await readYieldGroup('GME')).venues[1]).toMatchObject({ id: BLEND_FIXED_V2.id, figures: null, takeOutOnly: true })
})

it('counts as free only what the pool contract would let out, and never more than it holds', async () => {
  show({ v21: 2_000_000_0000000n })
  const [{ figures }] = (await readYieldGroup('GME')).venues
  // 1,895,724.47 is not lent out; 1.18 of it must stay, or the pool would be 100% lent.
  expect(V21.supplied - V21.borrowed).toBe(18_957_244_728_816n)
  expect(figures?.free).toBe(18_957_244_728_816n - 11_824_606n)
  mockBalance.mockResolvedValue(5n)
  expect((await readYieldGroup('GME')).venues[0].figures?.free).toBe(5n)
  // A balance that could not be read takes nothing away.
  mockBalance.mockResolvedValue(null)
  expect((await readYieldGroup('GME')).venues[0].figures?.free).toBe(18_957_232_904_210n)
})

it('says before anyone tries that a large position cannot all come out now, and what can', async () => {
  show({ v21: 2_000_000_0000000n })
  const [large] = (await readYieldGroup('GME')).venues
  expect(takeOutNow(large)).toEqual({ amount: 18_957_232_904_210n - 18_957_232_905n, all: false })
  show({ v21: 50_000_000n })
  const [small] = (await readYieldGroup('GME')).venues
  expect(takeOutNow(small)).toEqual({ amount: 50_000_000n, all: true })
})

it.each([2, 3, 4, 5, 6])('does not offer Fixed v2.1 for deposits at status %p', async (status) => {
  show({}, status)
  expect(takesDeposits((await readYieldGroup('GME')).venues[0])).toBe(false)
})

it('describes the rates without a vault, which mainnet does not have', () => {
  expect(rateNote('mainnet')).not.toMatch(/vault/i)
  expect(rateNote('mainnet')).toMatch(/not a promise/)
  expect(rateNote('testnet')).toMatch(/vault/i)
})
