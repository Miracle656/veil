/**
 * @jest-environment node
 *
 * The Blend pools Earn and Home read, and which of them takes new money, on
 * each network.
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
      if (!pool) throw new Error(`Pool ${id} did not answer.`)
      return pool
    },
  },
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 0, Withdraw: 1 },
}))
const mockChosen = { name: 'mainnet' as 'mainnet' | 'testnet' }
jest.mock('@/lib/network', () => ({
  getNetwork: () => ({
    name: mockChosen.name,
    rpcUrl: `https://${mockChosen.name}.invalid`,
    networkPassphrase: mockChosen.name === 'mainnet' ? 'Public Global Stellar Network ; September 2015' : 'Test SDF Network ; September 2015',
  }),
  getNetworkName: () => mockChosen.name,
}))

import { buildBlendSupplyXdr, configuredPoolIds, loadBlendPools, loadBlendPositions } from '../blend'
import { BLEND_FIXED_V2, BLEND_FIXED_V21, MAINNET_USDC } from '../yield/mainnet'
import { BLEND_LENDING_POOLS_TESTNET, BLEND_TEST_USDC } from '../yield/testnet'

const YIELDBLOX_V2 = 'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS'
const USDC = 10_000_000n

/** A pool as blend-sdk loads it: `supplied` of USDC, `borrowed` of it lent out, and what one account has in it. */
const pool = (id: string, status: number, supplied: bigint, borrowed: bigint, mine: bigint) => {
  const reserve = {
    assetId: MAINNET_USDC.contract,
    config: { index: 0 },
    estSupplyApy: 0.05,
    totalSupplyFloat: () => Number(supplied) / 1e7,
    totalSupply: () => supplied,
    totalLiabilities: () => borrowed,
  }
  return {
    id,
    metadata: { name: id.slice(0, 5), reserveList: [MAINNET_USDC.contract], status },
    reserves: new Map([[MAINNET_USDC.contract, reserve]]),
    loadUser: async () => ({ getSupplyBTokens: () => mine, getSupply: () => mine }),
  }
}

const before = { ...process.env }
beforeEach(() => {
  mockChosen.name = 'mainnet'
  mockPools.clear()
  mockPools.set(BLEND_FIXED_V21.id, pool(BLEND_FIXED_V21.id, 0, 1_000n * USDC, 995n * USDC, 20n * USDC))
  mockPools.set(BLEND_FIXED_V2.id, pool(BLEND_FIXED_V2.id, 3, 1_000n * USDC, 0n, 7n * USDC))
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  for (const name of Object.keys(process.env)) if (name.startsWith('NEXT_PUBLIC_BLEND_POOL_IDS')) delete process.env[name]
})
afterEach(() => {
  jest.restoreAllMocks()
  process.env = { ...before }
})

describe('the pools read', () => {
  it('on mainnet are Fixed v2.1 first, then Fixed V2, whatever is configured beside them', () => {
    expect(configuredPoolIds()).toEqual([BLEND_FIXED_V21.id, BLEND_FIXED_V2.id])
    process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET = BLEND_FIXED_V2.id
    expect(configuredPoolIds()).toEqual([BLEND_FIXED_V21.id, BLEND_FIXED_V2.id])
    process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET = YIELDBLOX_V2
    expect(configuredPoolIds()).toEqual([BLEND_FIXED_V21.id, BLEND_FIXED_V2.id, YIELDBLOX_V2])
  })

  it('never cross networks through the setting the two share', () => {
    const [testnetPool] = BLEND_LENDING_POOLS_TESTNET
    process.env.NEXT_PUBLIC_BLEND_POOL_IDS = `${testnetPool.id},${BLEND_FIXED_V2.id}`
    expect(configuredPoolIds()).toEqual([BLEND_FIXED_V21.id, BLEND_FIXED_V2.id])
    mockChosen.name = 'testnet'
    expect(configuredPoolIds()).toEqual([testnetPool.id])
  })

  it('on testnet are none unless configured, as before', () => {
    mockChosen.name = 'testnet'
    expect(configuredPoolIds()).toEqual([])
  })
})

describe('where new money goes on mainnet', () => {
  it('is Fixed v2.1 alone: Fixed V2 is read, and marked for taking out only', async () => {
    process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET = YIELDBLOX_V2
    mockPools.set(YIELDBLOX_V2, pool(YIELDBLOX_V2, 3, 1n, 0n, 0n))
    expect((await loadBlendPools()).map(({ id, takeOutOnly }) => [id, takeOutOnly])).toEqual([
      [BLEND_FIXED_V21.id, false],
      [BLEND_FIXED_V2.id, true],
      [YIELDBLOX_V2, true],
    ])
  })

  it.each([
    ['Fixed V2', BLEND_FIXED_V2.id],
    ['YieldBlox V2', YIELDBLOX_V2],
    ['a testnet pool', BLEND_LENDING_POOLS_TESTNET[0].id],
  ])('refuses to build a deposit into %s', async (_name, poolId) => {
    const deposit = { poolId, assetContract: MAINNET_USDC.contract, amountInStroops: USDC, supplierAddress: 'G', sourceAddress: 'G' }
    await expect(buildBlendSupplyXdr(deposit)).rejects.toThrow('Veil puts new money into Fixed v2.1 only on mainnet.')
  })

  it('refuses testnet’s USDC on mainnet', async () => {
    const deposit = { poolId: BLEND_FIXED_V21.id, assetContract: BLEND_TEST_USDC.contract, amountInStroops: USDC, supplierAddress: 'G', sourceAddress: 'G' }
    await expect(buildBlendSupplyXdr(deposit)).rejects.toThrow('That is not a mainnet asset.')
  })
})

describe('what a person has there', () => {
  it('is read in both pools, with what each could pay out of it now', async () => {
    const positions = await loadBlendPositions('GME')
    expect(positions.map(({ poolId, deposited, payable }) => [poolId, deposited, payable])).toEqual([
      // Of the 20 they have: the 5 free, less the 996 stroops that must stay, less a thousandth.
      [BLEND_FIXED_V21.id, '200000000', '49949004'],
      [BLEND_FIXED_V2.id, '70000000', '70000000'],
    ])
  })

  it('on testnet says nothing of what is payable, as before', async () => {
    mockChosen.name = 'testnet'
    const [position] = await loadBlendPositions('GME', { extraPools: [BLEND_FIXED_V21.id] })
    expect(position).not.toHaveProperty('payable')
  })
})

it('calls both mainnet pools what the yield screen calls them, not what their storage says', async () => {
  const names = (await loadBlendPools()).map(({ id, name }) => [id, name])
  expect(names).toEqual([
    [BLEND_FIXED_V21.id, 'Fixed v2.1'],
    [BLEND_FIXED_V2.id, 'Fixed V2'],
  ])
})
