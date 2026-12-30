/**
 * @jest-environment node
 *
 * The places the yield screen compares, read from what Blend's two testnet
 * lending pools and DeFindex's USDC vault answered on 18 December 2026
 * (fixtures/yield).
 */
// The SDK ships as ES modules, which this test runner does not load. PoolV2.load
// gives the pools the test puts here, made from what blend-sdk read on testnet.
const mockPools = new Map<string, unknown>()
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {
    load: async () => {
      throw new Error('Not a Blend v1 pool.')
    },
  },
  PoolV2: {
    load: async (_network: unknown, poolId: string) => {
      const pool = mockPools.get(poolId)
      if (!pool) throw new Error(`Pool ${poolId} did not answer.`)
      return pool
    },
  },
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: {},
}))

import type { Pool } from '@blend-capital/blend-sdk'
import { Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'

import type { ManagedFunds, StrategyTarget, VaultFees } from '../defindex'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC, DEFINDEX_USDC_VAULT_TESTNET } from '../yield/testnet'
import {
  RATE_NOTE,
  SPECTRA_GREYED,
  betterRate,
  betterRateLine,
  formatAmount,
  readPoolVenue,
  readVaultVenue,
  readYieldGroup,
  shownBps,
  sortVenues,
  vaultPayable,
  vaultRate,
  type PoolLoader,
  type VaultStrategy,
  type YieldVenue,
} from '../yield/venues'
import recorded from './fixtures/yield/blend-pools.json'
import { answerLedgerEntries, answerSimulations, asJson, recordedAnswer } from './fixtures/yield/testnetChain'

const net = { rpcUrl: 'https://rpc.invalid', networkPassphrase: 'Test SDF Network ; September 2015' }
const [v2, v21] = BLEND_LENDING_POOLS_TESTNET
const vault = DEFINDEX_USDC_VAULT_TESTNET

type RecordedPool = (typeof recorded.pools)[number]

function recordedPool(id: string): RecordedPool {
  const pool = recorded.pools.find((item) => item.id === id)
  if (!pool) throw new Error(`No recorded pool ${id}.`)
  return pool
}

/** A pool as blend-sdk loads it, with the figures it read on testnet. `supplied` is each holder's supply. */
function poolFrom(pool: RecordedPool, { supplied = {}, lends = true }: { supplied?: Record<string, bigint>; lends?: boolean } = {}) {
  const reserve = {
    estSupplyApy: pool.estSupplyApy,
    config: { index: pool.reserveIndex },
    totalSupply: () => BigInt(pool.totalSupply),
    totalLiabilities: () => BigInt(pool.totalLiabilities),
    getUtilizationFloat: () => pool.utilization,
  }
  return {
    metadata: { status: pool.status },
    reserves: new Map<string, typeof reserve>(lends ? [[BLEND_TEST_USDC.contract, reserve]] : []),
    loadUser: async (holder: string) => {
      if (holder === 'unreadable') throw new Error('network')
      return { getSupply: () => supplied[holder] ?? 0n }
    },
  }
}

/** Loads the given pools, and gives null for any other. */
const loaderOf =
  (pools: Record<string, unknown>): PoolLoader =>
  async (poolId) =>
    (pools[poolId] ?? null) as Pool | null

const bothPools = () => ({ [v2.id]: poolFrom(recordedPool(v2.id)), [v21.id]: poolFrom(recordedPool(v21.id)) })

/** Someone with 100.00 in TestnetV2, from when Veil still put money into it, and no shares of the vault. */
const OLD_LENDER = Keypair.random().publicKey()
const holdsNoShares = () =>
  answerSimulations((call) =>
    call.contract === vault.id && call.fn === 'balance' ? nativeToScVal(0n, { type: 'i128' }) : undefined,
  )
function withOldMoney() {
  mockPools.set(v2.id, poolFrom(recordedPool(v2.id), { supplied: { [OLD_LENDER]: 1_000_000_000n } }))
  holdsNoShares()
}

/**
 * The vault's recorded fetch_total_managed_funds answer, with `idle` idle and
 * `invested` in its one strategy, which lends to TestnetV2.
 */
function managedFundsWith(idle: bigint, invested: bigint): xdr.ScVal {
  const answer = recordedAnswer({ contract: vault.id, fn: 'fetch_total_managed_funds', args: asJson([]) })
  if (!answer) throw new Error('The recording has no fetch_total_managed_funds.')
  const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
  const changed = (fields: xdr.ScVal, values: Record<string, xdr.ScVal>) =>
    xdr.ScVal.scvMap(
      (fields.map() ?? []).map((entry) => {
        const name = String(scValToNative(entry.key()))
        return name in values ? new xdr.ScMapEntry({ key: entry.key(), val: values[name] }) : entry
      }),
    )
  return xdr.ScVal.scvVec(
    (answer.vec() ?? []).map((funds) => {
      const allocations = (funds.map() ?? []).find((entry) => scValToNative(entry.key()) === 'strategy_allocations')
      return changed(funds, {
        idle_amount: i128(idle),
        invested_amount: i128(invested),
        total_amount: i128(idle + invested),
        strategy_allocations: xdr.ScVal.scvVec(
          (allocations?.val().vec() ?? []).map((allocation) => changed(allocation, { amount: i128(invested) })),
        ),
      })
    }),
  )
}

/** A venue with only a rate, or unread when the rate is null. */
const venueAt = (id: string, rate: number | null): YieldVenue => ({
  kind: 'pool',
  id,
  asset: BLEND_TEST_USDC.contract,
  name: id,
  figures: rate === null ? null : { rate, size: 0n, free: 0n, lentOut: 0, held: null },
  unread: rate === null ? 'Not read.' : null,
  status: null,
  vault: null,
})

beforeEach(() => {
  mockPools.clear()
  for (const [id, pool] of Object.entries(bothPools())) mockPools.set(id, pool)
  answerSimulations()
  answerLedgerEntries()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => jest.restoreAllMocks())

describe('the group', () => {
  it('is USDC (Blend test), in Testnet v2.1 and the vault, with Spectra greyed', async () => {
    expect([v2.name, v21.name]).toEqual(['TestnetV2', 'Testnet v2.1'])
    const group = await readYieldGroup(null, net)
    expect(group.label).toBe('USDC (Blend test)')
    expect(group.asset).toBe(BLEND_TEST_USDC.contract)
    expect(group.decimals).toBe(7)
    expect(group.greyed).toEqual([SPECTRA_GREYED])
    expect(SPECTRA_GREYED.note).toBe('Mainnet only. Its router is not on testnet.')
  })

  // Breaks: TestnetV2 is offered to people who have nothing in it.
  it('leaves TestnetV2 out for someone with nothing in it, and for no one in particular', async () => {
    const forNobody = await readYieldGroup(null, net)
    expect(forNobody.venues.map((venue) => [venue.kind, venue.id, venue.figures?.rate])).toEqual([
      ['pool', v21.id, 0.1832927847514647],
      ['vault', vault.id, 0],
    ])
    holdsNoShares()
    const newcomer = await readYieldGroup(Keypair.random().publicKey(), net)
    expect(newcomer.venues.map((venue) => venue.id)).toEqual([v21.id, vault.id])
  })

  it('shows it, by rate, to someone who has money there, only to take it out', async () => {
    withOldMoney()
    const group = await readYieldGroup(OLD_LENDER, net)
    expect(group.venues.map((venue) => [venue.id, venue.figures?.rate, venue.figures?.held, venue.takeOutOnly])).toEqual([
      [v21.id, 0.1832927847514647, 0n, undefined],
      [v2.id, 0.1819835771327507, 1_000_000_000n, true],
      [vault.id, 0, 0n, undefined],
    ])
    expect(group.venues.every((venue) => venue.asset === BLEND_TEST_USDC.contract && venue.unread === null)).toBe(true)
  })

  it('shows it when it could not be read, after every place it could, and never as 0', async () => {
    mockPools.delete(v2.id)
    holdsNoShares()
    const group = await readYieldGroup(OLD_LENDER, net)
    expect(group.venues.map((venue) => venue.id)).toEqual([v21.id, vault.id, v2.id])
    const [, , unread] = group.venues
    expect(unread.figures).toBeNull()
    expect(unread.unread).toBe("Blend's TestnetV2 pool did not answer.")
    expect(unread.status).toBeNull()
  })

  it('states the rates for what they are', () => {
    expect(RATE_NOTE).toContain("Rates are estimates from Blend's published formula")
    expect(RATE_NOTE).toContain('They leave out BLND rewards.')
  })
})

describe('a pool', () => {
  it('gives its rate, its size, what is free and how much is lent out', async () => {
    const venue = await readPoolVenue(v2, null, loaderOf(bothPools()))
    expect(venue).toMatchObject({ kind: 'pool', id: v2.id, name: 'TestnetV2', unread: null, status: 0, vault: null })
    expect(venue.figures).toEqual({
      rate: 0.1819835771327507,
      size: 1_793_563_680_694n,
      free: 276_331_297_525n,
      lentOut: 0.8459318,
      held: null,
    })
  })

  it('gives its status as the pool reports it', async () => {
    expect((await readPoolVenue(v21, null, loaderOf(bothPools()))).status).toBe(1)
  })

  it("gives the holder's supply in it, and 0 for a holder with none", async () => {
    const holder = Keypair.random().publicKey()
    const pools = { [v2.id]: poolFrom(recordedPool(v2.id), { supplied: { [holder]: 1_000_000_000n } }) }
    expect((await readPoolVenue(v2, holder, loaderOf(pools))).figures?.held).toBe(1_000_000_000n)
    expect((await readPoolVenue(v2, Keypair.random().publicKey(), loaderOf(pools))).figures?.held).toBe(0n)
  })

  it('is unread when the holder cannot be read, rather than show their money as 0', async () => {
    const venue = await readPoolVenue(v2, 'unreadable', loaderOf(bothPools()))
    expect(venue.figures).toBeNull()
    expect(venue.unread).toBe('Could not read your money in TestnetV2.')
  })

  it("is unread when it does not lend Blend's test USDC", async () => {
    const venue = await readPoolVenue(v2, null, loaderOf({ [v2.id]: poolFrom(recordedPool(v2.id), { lends: false }) }))
    expect(venue.figures).toBeNull()
    expect(venue.unread).toBe('TestnetV2 does not lend USDC (Blend test).')
  })
})

describe('the vault', () => {
  it('with all of its money idle, earns 0, and all of it can be taken out', async () => {
    const venue = await readVaultVenue(null, loaderOf(bothPools()), net)
    expect(venue).toMatchObject({ kind: 'vault', id: vault.id, name: 'DeFindex USDC vault', unread: null, status: null })
    expect(venue.figures).toEqual({ rate: 0, size: 46_488_982_308n, free: 46_488_982_308n, lentOut: 0, held: null })
    expect(venue.vault?.fees).toEqual({ vaultFeeBps: 100, protocolShareBps: 2000 })
    expect(venue.vault?.funds).toMatchObject({ idle: 46_488_982_308n, invested: 0n, total: 46_488_982_308n })
    expect(venue.vault?.shares).toBeNull()
  })

  it('looks through its strategy to the pool it lends to, what that pool earns, and what it has not lent out', async () => {
    const venue = await readVaultVenue(null, loaderOf(bothPools()), net)
    expect(
      venue.vault?.strategies.map(({ allocation, target, rate, free }) => [
        allocation.amount,
        target?.asset,
        target?.pool,
        target?.reserveIndex,
        rate,
        free,
      ]),
    ).toEqual([[0n, BLEND_TEST_USDC.contract, v2.id, 3, 0.1819835771327507, 276_331_297_525n]])
  })

  it('can pay out its idle money and what its strategy can take back from the pool it lends to', async () => {
    // 10.00 idle and 40.00 in its strategy, which lends to TestnetV2.
    answerSimulations((call) =>
      call.contract === vault.id && call.fn === 'fetch_total_managed_funds' ? managedFundsWith(100_000_000n, 400_000_000n) : undefined,
    )
    // TestnetV2 with 25.00 not lent out: the strategy can take back no more than that.
    const tight = recordedPool(v2.id)
    const short = { ...tight, totalLiabilities: String(BigInt(tight.totalSupply) - 250_000_000n) }
    const venue = await readVaultVenue(null, loaderOf({ [v2.id]: poolFrom(short), [v21.id]: poolFrom(recordedPool(v21.id)) }), net)
    expect(venue.figures).toMatchObject({ size: 500_000_000n, free: 350_000_000n, lentOut: 0.8 })
    expect(venue.vault?.strategies.map(({ free }) => free)).toEqual([250_000_000n])
    // With TestnetV2 as it was, 27,633.13 not lent out, all of it can come out.
    expect((await readVaultVenue(null, loaderOf(bothPools()), net)).figures?.free).toBe(500_000_000n)
  })

  it('is unread when the pool its money is in cannot be read, rather than say what it can pay out', async () => {
    answerSimulations((call) =>
      call.contract === vault.id && call.fn === 'fetch_total_managed_funds' ? managedFundsWith(100_000_000n, 400_000_000n) : undefined,
    )
    const venue = await readVaultVenue(null, loaderOf({ [v21.id]: poolFrom(recordedPool(v21.id)) }), net)
    expect(venue.figures).toBeNull()
    expect(venue.unread).toBe("Could not read what the vault's strategy earns.")
  })

  it("gives what a holder's shares are worth", async () => {
    const holder = Keypair.random().publicKey()
    answerSimulations((call) =>
      call.contract === vault.id && call.fn === 'balance' && call.args === asJson([holder])
        ? nativeToScVal(10_000_000n, { type: 'i128' })
        : undefined,
    )
    const venue = await readVaultVenue(holder, loaderOf(bothPools()), net)
    expect(venue.vault?.shares).toBe(10_000_000n)
    expect(venue.figures?.held).toBe(10_005_146n)
  })

  it('gives 0 for a holder with no shares, without asking what none are worth', async () => {
    const holder = Keypair.random().publicKey()
    const asked = answerSimulations((call) =>
      call.contract === vault.id && call.fn === 'balance' ? nativeToScVal(0n, { type: 'i128' }) : undefined,
    )
    const venue = await readVaultVenue(holder, loaderOf(bothPools()), net)
    expect(venue.figures?.held).toBe(0n)
    expect(venue.vault?.shares).toBe(0n)
    expect(asked.map(({ fn }) => fn)).not.toContain('get_asset_amounts_per_shares')
  })

  it('is unread when the vault does not answer', async () => {
    answerSimulations(() => 'fail')
    const venue = await readVaultVenue(null, loaderOf(bothPools()), net)
    expect(venue.figures).toBeNull()
    expect(venue.vault).toBeNull()
    expect(venue.unread).toBe('The DeFindex vault did not answer.')
  })
})

describe("the vault's rate", () => {
  const fees: VaultFees = { vaultFeeBps: 100, protocolShareBps: 2000 }
  const funds = (idle: bigint, amounts: bigint[]): ManagedFunds => {
    const invested = amounts.reduce((sum, amount) => sum + amount, 0n)
    return {
      asset: BLEND_TEST_USDC.contract,
      idle,
      invested,
      total: idle + invested,
      strategies: amounts.map((amount, i) => ({ strategy: `strategy-${i}`, amount, paused: false })),
    }
  }
  const strategies = (managed: ManagedFunds, rates: (number | null)[]): VaultStrategy[] =>
    managed.strategies.map((allocation, i) => ({ allocation, target: null, rate: rates[i], free: null }))

  it('is 0 with all of its money idle, whatever its strategy would earn', () => {
    const managed = funds(46_488_982_308n, [0n])
    expect(vaultRate(managed, strategies(managed, [0.18]), fees)).toBe(0)
    expect(vaultRate(managed, strategies(managed, [null]), fees)).toBe(0)
  })

  it('is 0 with nothing in it', () => {
    const managed = funds(0n, [0n])
    expect(vaultRate(managed, strategies(managed, [0.18]), fees)).toBe(0)
  })

  it("is its strategies' rates, weighted by the money in each, less the vault's fee", () => {
    const managed = funds(40n, [60n])
    expect(vaultRate(managed, strategies(managed, [0.18]), fees)).toBeCloseTo(0.6 * 0.18 * 0.99, 12)
    const two = funds(0n, [25n, 75n])
    expect(vaultRate(two, strategies(two, [0.2, 0.1]), { vaultFeeBps: 0, protocolShareBps: 0 })).toBeCloseTo(0.125, 12)
  })

  it('is not read when a strategy holding money has no rate', () => {
    const managed = funds(40n, [60n])
    expect(vaultRate(managed, strategies(managed, [null]), fees)).toBeNull()
  })
})

describe('what the vault can pay out now', () => {
  const funds = (idle: bigint, amounts: bigint[]): ManagedFunds => {
    const invested = amounts.reduce((sum, amount) => sum + amount, 0n)
    return {
      asset: BLEND_TEST_USDC.contract,
      idle,
      invested,
      total: idle + invested,
      strategies: amounts.map((amount, i) => ({ strategy: `strategy-${i}`, amount, paused: false })),
    }
  }
  /** A strategy lending to `pool`, reserve 3, which has `free` not lent out (null: not read). */
  const target = (pool: string): StrategyTarget => ({
    strategy: `strategy-of-${pool}`,
    asset: BLEND_TEST_USDC.contract,
    pool,
    reserveIndex: 3,
    keeper: null,
    wasmHash: null,
  })
  const lending = (managed: ManagedFunds, places: { pool: string | null; free: bigint | null }[]): VaultStrategy[] =>
    managed.strategies.map((allocation, i) => ({
      allocation,
      target: places[i].pool === null ? null : target(places[i].pool as string),
      rate: 0.18,
      free: places[i].free,
    }))

  it('is all that sits idle when its strategies hold nothing, whatever they could take back', () => {
    const managed = funds(46_488_982_308n, [0n])
    expect(vaultPayable(managed, lending(managed, [{ pool: null, free: null }]))).toBe(46_488_982_308n)
  })

  it('adds what its strategies hold when their pools have that much not lent out', () => {
    const managed = funds(40n, [60n])
    expect(vaultPayable(managed, lending(managed, [{ pool: v2.id, free: 1_000n }]))).toBe(100n)
  })

  it('adds only what the pool has not lent out when that is less', () => {
    const managed = funds(40n, [60n])
    expect(vaultPayable(managed, lending(managed, [{ pool: v2.id, free: 30n }]))).toBe(70n)
  })

  it('takes from each strategy in proportion, so the pool with least free for its share sets the rest', () => {
    // 25 in v2 with 100 free, 75 in v2.1 with 30 free: taking 40 takes 10 from v2 and 30 from v2.1.
    const managed = funds(0n, [25n, 75n])
    expect(
      vaultPayable(managed, lending(managed, [{ pool: v2.id, free: 100n }, { pool: v21.id, free: 30n }])),
    ).toBe(40n)
  })

  it('counts two strategies in one pool against that pool’s free money once', () => {
    const managed = funds(5n, [25n, 75n])
    expect(
      vaultPayable(managed, lending(managed, [{ pool: v2.id, free: 50n }, { pool: v2.id, free: 50n }])),
    ).toBe(55n)
  })

  it('is not read when a strategy holding money, or its pool, could not be read', () => {
    const managed = funds(40n, [60n])
    expect(vaultPayable(managed, lending(managed, [{ pool: v2.id, free: null }]))).toBeNull()
    expect(vaultPayable(managed, lending(managed, [{ pool: null, free: 1_000n }]))).toBeNull()
  })
})

describe('order', () => {
  it('puts the read places by rate, highest first, then the unread ones in the order given', () => {
    const sorted = sortVenues([venueAt('a', null), venueAt('b', 0.1), venueAt('c', null), venueAt('d', 0.2), venueAt('e', 0)])
    expect(sorted.map((venue) => venue.id)).toEqual(['d', 'b', 'e', 'a', 'c'])
  })
})

describe('a better rate', () => {
  it('states the higher rate elsewhere, the gap, and that moving is two transactions', async () => {
    withOldMoney()
    const { venues } = await readYieldGroup(OLD_LENDER, net)
    const better = betterRate(venues, v2.id)
    expect(better?.to.id).toBe(v21.id)
    // 18.33% less 18.20%, as shown.
    expect(better?.gapBps).toBe(13)
    expect(better && betterRateLine(better)).toBe(
      'Testnet v2.1 earns an estimated 18.33% a year, 0.13 points more than TestnetV2 at 18.20%. ' +
        'Moving is two transactions, approved with your passkey once.',
    )
  })

  it('states it from the vault too', async () => {
    const { venues } = await readYieldGroup(null, net)
    const better = betterRate(venues, vault.id)
    expect(better && betterRateLine(better)).toBe(
      'Testnet v2.1 earns an estimated 18.33% a year, 18.33 points more than DeFindex USDC vault at 0.00%. ' +
        'Moving is two transactions, approved with your passkey once.',
    )
  })

  it('says nothing where the money already earns the most', async () => {
    const { venues } = await readYieldGroup(null, net)
    expect(betterRate(venues, v21.id)).toBeNull()
  })

  it('works from the rates as shown, so the gap it states is the gap between the two numbers on the screen', () => {
    // 18.3349% shows as 18.33% and 17.3351% as 17.34%: 0.99 points apart, though the exact gap is 0.9998.
    const better = betterRate([venueAt('a', 0.173351), venueAt('b', 0.183349)], 'a')
    expect(better?.gapBps).toBe(99)
    expect(better && betterRateLine(better)).toBe(
      'b earns an estimated 18.33% a year, 0.99 points more than a at 17.34%. Moving is two transactions, approved with your passkey once.',
    )
    expect(shownBps(0.183349)).toBe(1833)
    expect(shownBps(0.10005)).toBe(1001)
    expect(shownBps(Number.NaN)).toBeNull()
  })

  it('says nothing about a gap under 0.01 points as shown, or a rate it could not read', () => {
    // 10.004% shows as 10.00%, the same as 10%.
    expect(betterRate([venueAt('a', 0.1), venueAt('b', 0.10004)], 'a')).toBeNull()
    expect(betterRate([venueAt('a', 0.1), venueAt('b', 0.1002)], 'a')?.to.id).toBe('b')
    expect(betterRate([venueAt('a', null), venueAt('b', 0.2)], 'a')).toBeNull()
    expect(betterRate([venueAt('a', 0.1), venueAt('b', null)], 'a')).toBeNull()
    expect(betterRate([venueAt('a', 0.1)], 'missing')).toBeNull()
  })
})

describe('amounts', () => {
  it('groups thousands and rounds half up, in the asset’s 7 decimals by default', () => {
    expect(formatAmount(1_793_563_280_678n)).toBe('179,356.33')
    expect(formatAmount(46_488_982_308n)).toBe('4,648.90')
    expect(formatAmount(50_000n)).toBe('0.01')
    expect(formatAmount(49_999n)).toBe('0.00')
    expect(formatAmount(-12_345_678n)).toBe('-1.23')
    expect(formatAmount(-1n)).toBe('0.00')
  })

  it('takes other decimals and digits', () => {
    expect(formatAmount(29_617_360n, 7, 4)).toBe('2.9617')
    expect(formatAmount(1_234_567n, 0)).toBe('1,234,567')
    expect(formatAmount(1_234_567n, 2, 0)).toBe('12,346')
  })
})
