jest.mock('@stellar/stellar-sdk', () => ({
  Asset: class {
    constructor(private readonly code: string) {}
    static native() {
      return { contractId: () => 'CXLM' }
    }
    contractId() {
      return `C${this.code}`
    }
  },
  Account: class {},
  BASE_FEE: '100',
  TransactionBuilder: class {},
  xdr: { Operation: { fromXDR: jest.fn() } },
  rpc: {
    Server: class {},
    Api: { isSimulationError: () => false },
    assembleTransaction: jest.fn(),
  },
}))

jest.mock('@/lib/network', () => ({
  getNetwork: () => ({
    name: 'mainnet',
    rpcUrl: 'https://rpc.invalid',
    networkPassphrase: ['Public Global Stellar Network', 'September 2015'].join(' ; '),
  }),
  getUsdcIssuer: () => 'GISSUER',
}))
jest.mock('../fees', () => ({ inclusionFee: () => '100' }))

const mockPoolV2Load = jest.fn()
const mockPoolV1Load = jest.fn()

jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV2: { load: (...args: unknown[]) => mockPoolV2Load(...args) },
  PoolV1: { load: (...args: unknown[]) => mockPoolV1Load(...args) },
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 2, Withdraw: 3 },
}))

import { loadBlendPools } from '../blend'

function reserve(assetId: string, supplyApy: number, utilization = 0.5, totalSupplied = 10_000) {
  return {
    assetId,
    totalSupply: () => BigInt(totalSupplied),
    totalSupplyFloat: () => totalSupplied,
    estSupplyApy: supplyApy,
    getUtilizationFloat: () => utilization,
  }
}

describe('Blend savings reserve data', () => {
  const originalPoolIds = process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET

  beforeEach(() => {
    mockPoolV1Load.mockReset()
    mockPoolV2Load.mockReset()
    process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET = 'CPOOL'
  })

  afterEach(() => {
    if (originalPoolIds === undefined) delete process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET
    else process.env.NEXT_PUBLIC_BLEND_POOL_IDS_MAINNET = originalPoolIds
  })

  it('keeps APY attached to the reserve that supplies it and marks unverified tokens as null code', async () => {
    mockPoolV2Load.mockResolvedValue({
      id: 'CPOOL',
      metadata: { name: 'Pool', reserveList: ['CXLM', 'CUSDC', 'CUNKNOWN'], status: 0 },
      reserves: new Map([
        ['CXLM', reserve('CXLM', 0.0123, 0.95, 500)],
        ['CUSDC', reserve('CUSDC', 0.0456, 0.2, 1200)],
        ['CUNKNOWN', reserve('CUNKNOWN', 0.08, 0.4, 300)],
      ]),
    })

    await expect(loadBlendPools()).resolves.toEqual([{
      id: 'CPOOL',
      name: 'Pool',
      reserves: [
        { asset: 'CXLM', code: 'XLM', supplyApy: 0.0123, totalSupplied: 500, utilization: 0.95 },
        { asset: 'CUSDC', code: 'USDC', supplyApy: 0.0456, totalSupplied: 1200, utilization: 0.2 },
        { asset: 'CUNKNOWN', code: null, supplyApy: 0.08, totalSupplied: 300, utilization: 0.4 },
      ],
      assets: ['CXLM', 'CUSDC', 'CUNKNOWN'],
      status: 0,
    }])
  })

  it('preserves an unavailable protocol rate as null instead of displaying zero', async () => {
    mockPoolV2Load.mockResolvedValue({
      id: 'CPOOL',
      metadata: { name: 'Pool', reserveList: ['CXLM'], status: 0 },
      reserves: new Map([['CXLM', reserve('CXLM', Number.NaN, Number.NaN)]]),
    })

    const [pool] = await loadBlendPools()

    expect(pool.reserves[0].supplyApy).toBeNull()
    expect(pool.reserves[0].utilization).toBeNull()
  })
})
