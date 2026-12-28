// @stellar/stellar-sdk needs TextEncoder at module load; jsdom omits it.
import { TextEncoder, TextDecoder } from 'util'
Object.assign(globalThis, { TextEncoder, TextDecoder })

/**
 * #1308 — the quote/guard half of Soroswap liquidity.
 *
 * These tests pin the three refusals the issue calls out — a one-sided
 * balance, a slippage breach, and a pair with no pool — plus the maths the
 * confirm step shows: the proportional second amount, the LP minted, and both
 * payout amounts on removal.
 */

import { Account, Address, BASE_FEE, Keypair, Networks, Operation, StrKey, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk'
import { SupportedProtocols } from '@soroswap/sdk'
import { getSoroswapClient, getSoroswapNetwork } from '@/lib/soroswap'
import {
  FEE_UNAVAILABLE_SENTENCE,
  POSITIONS_UNAVAILABLE_MESSAGE,
  SOROSWAP_LIQUIDITY_UNAVAILABLE_MESSAGE,
  SOROSWAP_ROUTER_IDS,
  addLiquiditySlippageBreach,
  baseReserveStroops,
  buildAddLiquidityXdr,
  buildRemoveLiquidityXdr,
  formatNetworkFee,
  formatStroops,
  getSoroswapLiquidityPool,
  getSoroswapPositions,
  heldStroops,
  isSoroswapLiquidityEnabled,
  liquidityBalanceIssue,
  lpForPercent,
  nativeXlmDepositIssue,
  parseAmountToStroops,
  parseSoroswapPool,
  parseSoroswapPosition,
  quoteAddLiquidity,
  quoteRemoveLiquidity,
  readLpTotalSupply,
  removeLiquiditySlippageBreach,
  simulateLiquidityFee,
  verifyLiquidityTransaction,
  xlmCapacity,
  type HeldBalance,
  type LiquidityTransactionExpectation,
  type SoroswapPoolView,
} from '../soroswapLiquidity'

jest.mock('@/lib/soroswap', () => ({
  getSoroswapClient: jest.fn(),
  getSoroswapNetwork: jest.fn(() => 'testnet'),
}))

/**
 * Contract and account addresses are generated per run rather than committed
 * as literals: nothing in this file should look like a live identifier.
 */
function randomContract(): string {
  return StrKey.encodeContract(Keypair.random().rawPublicKey())
}

const TOKEN_A = randomContract() // stands in for an XLM SAC
const TOKEN_B = randomContract() // stands in for a USDC SAC
const POOL_ADDRESS = randomContract()

const client = {
  getPoolByTokens: jest.fn(),
  addLiquidity: jest.fn(),
  removeLiquidity: jest.fn(),
  getUserPositions: jest.fn(),
  getTokenBalance: jest.fn(),
}

const XLM = { code: 'XLM', issuer: null }
const USDC = { code: 'USDC', issuer: Keypair.random().publicKey() }

/**
 * A router call shaped exactly like the Soroswap router interface. The contract
 * defaults to the pinned testnet router, so a passing fixture is a call to the
 * contract the wallet is supposed to sign for.
 */
function liquidityXdr(params: {
  fn: 'add_liquidity' | 'remove_liquidity'
  to: string
  minA: bigint
  minB: bigint
  tokenA?: string
  tokenB?: string
  contract?: string
  amountA?: bigint
  amountB?: bigint
  liquidity?: bigint
}): string {
  const account = new Account(Keypair.random().publicKey(), '0')
  const tokens = [
    new Address(params.tokenA ?? TOKEN_A).toScVal(),
    new Address(params.tokenB ?? TOKEN_B).toScVal(),
  ]
  const tail = [
    nativeToScVal(params.minA, { type: 'i128' }),
    nativeToScVal(params.minB, { type: 'i128' }),
    new Address(params.to).toScVal(),
    nativeToScVal(1_800_000_000, { type: 'u64' }),
  ]
  const args =
    params.fn === 'add_liquidity'
      ? [
          ...tokens,
          nativeToScVal(params.amountA ?? 1_000_0000000n, { type: 'i128' }),
          nativeToScVal(params.amountB ?? 500_0000000n, { type: 'i128' }),
          ...tail,
        ]
      : [
          ...tokens,
          nativeToScVal(params.liquidity ?? 250_0000000n, { type: 'i128' }),
          ...tail,
        ]
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(
      Operation.invokeContractFunction({
        contract: params.contract ?? SOROSWAP_ROUTER_IDS.testnet,
        function: params.fn,
        args,
      }),
    )
    .setTimeout(30)
    .build()
    .toXDR()
}

function pool(overrides: Partial<SoroswapPoolView> = {}): SoroswapPoolView {
  return {
    address: POOL_ADDRESS,
    tokenA: TOKEN_A,
    tokenB: TOKEN_B,
    reserveA: 1_000_0000000n, // 1000 XLM
    reserveB: 500_0000000n, // 500 USDC, so 1 XLM = 0.5 USDC
    lpSupply: null,
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(getSoroswapClient as jest.Mock).mockReturnValue(client)
})

describe('finding the pool', () => {
  it('quotes the pool the pair actually has, in the requested token order', async () => {
    client.getPoolByTokens.mockResolvedValue([
      {
        protocol: SupportedProtocols.SOROSWAP,
        address: POOL_ADDRESS,
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        reserveA: '10000000000',
        reserveB: '5000000000',
      },
    ])
    const lookup = await getSoroswapLiquidityPool(TOKEN_A, TOKEN_B, 'XLM', 'USDC')
    expect(lookup).toMatchObject({ ok: true, pool: { address: POOL_ADDRESS } })
  })

  it('reports a nonexistent pair as having no pool, without inventing one', async () => {
    client.getPoolByTokens.mockResolvedValue([])
    const lookup = await getSoroswapLiquidityPool(TOKEN_A, TOKEN_B, 'XLM', 'USDC')
    expect(lookup).toEqual({
      ok: false,
      kind: 'none',
      reason:
        'No Soroswap pool exists for XLM / USDC. Veil does not create or guess a pool — choose a pair the wallet already holds assets for.',
    })
  })

  it('discards a pool record for different tokens', async () => {
    client.getPoolByTokens.mockResolvedValue([
      {
        protocol: SupportedProtocols.SOROSWAP,
        address: POOL_ADDRESS,
        tokenA: TOKEN_B,
        tokenB: 'COTHER',
        reserveA: '1',
        reserveB: '1',
      },
    ])
    expect(await getSoroswapLiquidityPool(TOKEN_A, TOKEN_B, 'XLM', 'USDC')).toMatchObject({
      ok: false,
      kind: 'mismatch',
    })
  })

  it('says so when this build has no Soroswap client', async () => {
    ;(getSoroswapClient as jest.Mock).mockReturnValue(null)
    expect(await getSoroswapLiquidityPool(TOKEN_A, TOKEN_B, 'XLM', 'USDC')).toMatchObject({
      ok: false,
      kind: 'unavailable',
    })
  })

  it('accepts a pool record whose reserves are in reverse token order', () => {
    const parsed = parseSoroswapPool(
      { protocol: 'soroswap', address: POOL_ADDRESS, tokenA: TOKEN_B, tokenB: TOKEN_A, reserveA: '7', reserveB: '9' },
      TOKEN_A,
      TOKEN_B,
    )
    expect(parsed).toMatchObject({ reserveA: 9n, reserveB: 7n })
  })
})

describe('one-sided balance is explained early', () => {
  const balances = (entries: Array<[string, string | null, string]>): HeldBalance[] =>
    entries.map(([code, issuer, balance]) => ({ code, issuer, balance }))

  it('explains holding one side, and names the missing asset', () => {
    const note = liquidityBalanceIssue({
      pairA: XLM,
      pairB: USDC,
      labelA: 'XLM',
      labelB: 'USDC',
      balances: balances([['XLM', null, '12.0']]),
    })
    expect(note).toBe(
      'You hold XLM but no USDC. A Soroswap pool takes both assets at its current ratio, so this add needs USDC as well as XLM.',
    )
  })

  it('explains holding neither side', () => {
    expect(
      liquidityBalanceIssue({
        pairA: XLM,
        pairB: USDC,
        labelA: 'XLM',
        labelB: 'USDC',
        balances: [],
      }),
    ).toMatch(/hold neither XLM nor USDC/)
  })

  it('explains a balance that is short of the ratio requirement, not just empty', () => {
    const note = liquidityBalanceIssue({
      pairA: XLM,
      pairB: USDC,
      labelA: 'XLM',
      labelB: 'USDC',
      balances: balances([
        ['XLM', null, '10'],
        ['USDC', USDC.issuer, '2'],
      ]),
      requiredB: 500_0000000n,
    })
    expect(note).toBe(
      "This deposit needs 500 USDC at the pool's ratio, but you hold 2 USDC. Lower the XLM amount or add USDC first.",
    )
  })

  it('checks the reserve against maxB, so a deposit the fresh amount would allow is refused', () => {
    const result = quoteAddLiquidity(pool(), 100_0000000n, 50, 0n, null)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const held = balances([
      ['XLM', null, '100'],
      ['USDC', USDC.issuer, '50.1'],
    ])
    const base = { pairA: XLM, pairB: USDC, labelA: 'XLM', labelB: 'USDC', balances: held }

    // The fresh amount (50 USDC) fits the balance…
    expect(
      liquidityBalanceIssue({ ...base, requiredA: result.quote.amountA, requiredB: result.quote.amountB }),
    ).toBeNull()
    // …but the 50.25 USDC the transaction may spend at 0.5% slippage does not.
    expect(liquidityBalanceIssue({ ...base, requiredA: result.quote.amountA, requiredB: result.quote.maxB })).toBe(
      "This deposit needs 50.25 USDC at the pool's ratio, but you hold 50.1 USDC. Lower the XLM amount or add USDC first.",
    )
  })

  it('is silent when both sides cover the quote', () => {
    expect(
      liquidityBalanceIssue({
        pairA: XLM,
        pairB: USDC,
        labelA: 'XLM',
        labelB: 'USDC',
        balances: balances([
          ['XLM', null, '10'],
          ['USDC', USDC.issuer, '5'],
        ]),
        requiredA: 1_0000000n,
        requiredB: 1_0000000n,
      }),
    ).toBeNull()
  })

  it('matches a held asset by issuer, not by code alone', () => {
    const impostor = Keypair.random().publicKey()
    expect(heldStroops([{ code: 'USDC', issuer: impostor, balance: '9' }], USDC)).toBe(0n)
  })
})

describe('add liquidity quote', () => {
  it('derives the second amount from reserves, mints the proportional LP and shows both shares', () => {
    const result = quoteAddLiquidity(pool({ lpSupply: 1_000_0000000n }), 100_0000000n, 50, 0n, 1_000_0000000n)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.quote.amountB).toBe(50_0000000n) // 1 XLM = 0.5 USDC
    expect(result.quote.mintedLp).toBe(100_0000000n) // 10% of reserves mints 10% of supply
    expect(result.quote.shareBefore).toBe(0)
    // 100 of 1000 LP minted against a 1000 supply leaves 100 / 1100 after.
    expect(result.quote.shareAfter).toBeCloseTo(100 / 1100, 10)
    expect(result.quote.minB).toBe(49_7500000n) // 0.5% slippage
  })

  it('adds the new LP to an existing position when showing the resulting share', () => {
    const result = quoteAddLiquidity(pool({ lpSupply: 1_000_0000000n }), 100_0000000n, 50, 100_0000000n, 1_000_0000000n)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.quote.shareBefore).toBeCloseTo(0.1, 10)
    expect(result.quote.shareAfter).toBeCloseTo(200 / 1100, 10)
  })

  it('says the LP minted cannot be shown when supply is unknown, rather than guessing', () => {
    const result = quoteAddLiquidity(pool(), 100_0000000n, 50, 0n, null)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.quote.mintedLp).toBeNull()
    expect(result.quote.shareAfter).toBeNull()
  })
})

describe('slippage breach', () => {
  it('refuses an add whose second amount moved beyond the reviewed tolerance', () => {
    const reviewed = quoteAddLiquidity(pool(), 100_0000000n, 50, 0n, null)
    expect(reviewed.ok).toBe(true)
    if (!reviewed.ok) return
    // 50 USDC reviewed, 0.5% allowance = 50.25 USDC.
    expect(addLiquiditySlippageBreach(reviewed.quote, 50_2000000n, 50)).toBeNull()
    expect(addLiquiditySlippageBreach(reviewed.quote, 51_0000000n, 50)).toMatch(
      /above the 50\.25 you approved at 0\.5% slippage/,
    )
  })

  it('refuses a removal whose payout fell below the reviewed minimum', () => {
    const reviewed = quoteRemoveLiquidity(pool({ lpSupply: 1_000_0000000n }), 100_0000000n, 50, 1_000_0000000n, 100_0000000n)
    expect(reviewed.ok).toBe(true)
    if (!reviewed.ok) return
    const current = quoteRemoveLiquidity(pool({ lpSupply: 1_000_0000000n }), 100_0000000n, 50, 1_000_0000000n, 100_0000000n)
    expect(current.ok).toBe(true)
    if (!current.ok) return
    expect(removeLiquiditySlippageBreach(reviewed.quote, current.quote, 50)).toBeNull()

    const moved = { ...current.quote, amountA: reviewed.quote.minA - 1n }
    expect(removeLiquiditySlippageBreach(reviewed.quote, moved, 50)).toMatch(/less than the minimum/)
  })
})

describe('remove liquidity quote', () => {
  it('states the expected amounts of both assets', () => {
    const result = quoteRemoveLiquidity(pool({ lpSupply: 1_000_0000000n }), 250_0000000n, 50, 1_000_0000000n, 500_0000000n)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.quote.amountA).toBe(250_0000000n)
    expect(result.quote.amountB).toBe(125_0000000n)
    expect(result.quote.minA).toBe(248_7500000n)
    expect(result.quote.minB).toBe(124_3750000n)
    expect(result.quote.shareBurned).toBeCloseTo(0.25, 10)
  })

  it('refuses more LP than the account holds', () => {
    const result = quoteRemoveLiquidity(pool({ lpSupply: 1_000_0000000n }), 600_0000000n, 50, 1_000_0000000n, 500_0000000n)
    expect(result).toEqual({
      ok: false,
      reason: 'You cannot remove more LP tokens than this account holds.',
    })
  })

  it('refuses to quote a payout against an unknown LP supply', () => {
    expect(quoteRemoveLiquidity(pool(), 1n, 50, null, 1n)).toMatchObject({ ok: false })
  })
})

describe('building the transactions', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SOROSWAP_LIQUIDITY_ENABLED = 'true'
  })

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_SOROSWAP_LIQUIDITY_ENABLED
    delete process.env.NEXT_PUBLIC_SOROSWAP_LIQUIDITY_MAINNET
  })

  it('builds an add with exactly the reviewed amounts and returns the XDR', async () => {
    client.addLiquidity.mockResolvedValue({
      xdr: 'ADD_XDR',
      type: 'add_liquidity',
      poolInfo: { address: POOL_ADDRESS },
      minAmountA: '995000000',
      minAmountB: '497500000',
    })
    const result = await buildAddLiquidityXdr({
      tokenA: TOKEN_A,
      tokenB: TOKEN_B,
      amountA: 1_0000000n,
      amountB: 500_0000n,
      to: 'GTEST',
      slippageBps: 50,
    })
    expect(client.addLiquidity).toHaveBeenCalledWith(
      {
        assetA: TOKEN_A,
        assetB: TOKEN_B,
        amountA: 1_0000000n,
        amountB: 500_0000n,
        to: 'GTEST',
        slippageBps: '50',
      },
      'testnet',
    )
    expect(result).toMatchObject({ ok: true, built: { xdr: 'ADD_XDR' } })
  })

  it('builds a removal with both expected amounts', async () => {
    client.removeLiquidity.mockResolvedValue({
      xdr: 'REMOVE_XDR',
      type: 'remove_liquidity',
      poolInfo: { address: POOL_ADDRESS },
      minAmountA: '1',
      minAmountB: '1',
    })
    const result = await buildRemoveLiquidityXdr({
      tokenA: TOKEN_A,
      tokenB: TOKEN_B,
      liquidity: 250_0000000n,
      amountA: 250_0000000n,
      amountB: 125_0000000n,
      to: 'GTEST',
      slippageBps: 50,
    })
    expect(client.removeLiquidity).toHaveBeenCalledWith(
      expect.objectContaining({
        liquidity: 250_0000000n,
        amountA: 250_0000000n,
        amountB: 125_0000000n,
      }),
      'testnet',
    )
    expect(result).toMatchObject({ ok: true, built: { xdr: 'REMOVE_XDR' } })
  })

  it('surfaces the router reason instead of a generic failure', async () => {
    client.addLiquidity.mockRejectedValue({ message: 'Missing trustline for USDC' })
    expect(
      await buildAddLiquidityXdr({
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        amountA: 1n,
        amountB: 1n,
        to: 'GTEST',
        slippageBps: 50,
      }),
    ).toEqual({ ok: false, reason: 'Missing trustline for USDC' })
  })
})

describe('the transaction is checked against the reviewed quote before signing', () => {
  const to = Keypair.random().publicKey()
  const expected = {
    action: 'add_liquidity' as const,
    network: 'testnet',
    tokenA: TOKEN_A,
    tokenB: TOKEN_B,
    to,
    minAmountA: 995_0000000n,
    minAmountB: 497_5000000n,
    amountA: 1_000_0000000n,
    amountB: 500_0000000n,
  }

  const verify = (xdr: string, expectation: LiquidityTransactionExpectation = expected) =>
    verifyLiquidityTransaction({ xdr, networkPassphrase: Networks.TESTNET, expected: expectation })

  it('accepts the router call that matches the review', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to,
      minA: expected.minAmountA,
      minB: expected.minAmountB,
    })
    expect(verify(xdr)).toBeNull()
  })

  it('refuses a transaction that calls the other router function', () => {
    const xdr = liquidityXdr({
      fn: 'remove_liquidity',
      to,
      minA: expected.minAmountA,
      minB: expected.minAmountB,
    })
    expect(verify(xdr)).toMatch(/instead of add_liquidity/)
  })

  it('refuses a transaction that sends the position to another account', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to: Keypair.random().publicKey(),
      minA: expected.minAmountA,
      minB: expected.minAmountB,
    })
    expect(verify(xdr)).toMatch(/instead of your account/)
  })

  it('refuses a transaction built for different assets than the reviewed pair', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      tokenA: randomContract(),
      to,
      minA: expected.minAmountA,
      minB: expected.minAmountB,
    })
    expect(verify(xdr)).toMatch(/different assets/)
  })

  it('refuses minimums below the reviewed quote', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to,
      minA: expected.minAmountA - 1n,
      minB: expected.minAmountB,
    })
    expect(verify(xdr)).toMatch(/below the/)
  })

  it('accepts the reviewed pair when the router names it in the other order', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      tokenA: TOKEN_B,
      tokenB: TOKEN_A,
      amountA: expected.amountB,
      amountB: expected.amountA,
      to,
      minA: expected.minAmountB,
      minB: expected.minAmountA,
    })
    expect(verify(xdr)).toBeNull()
  })

  it('refuses a swapped call whose minimum on the right asset is too low', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      tokenA: TOKEN_B,
      tokenB: TOKEN_A,
      amountA: expected.amountB,
      amountB: expected.amountA,
      to,
      minA: expected.minAmountB,
      minB: expected.minAmountA - 1n,
    })
    expect(verify(xdr)).toMatch(/below the/)
  })

  it('refuses a swapped call that asks for more of an asset than reviewed', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      tokenA: TOKEN_B,
      tokenB: TOKEN_A,
      amountA: expected.amountB,
      amountB: expected.amountA + 1n,
      to,
      minA: expected.minAmountB,
      minB: expected.minAmountA,
    })
    expect(verify(xdr)).toMatch(/more than the/)
  })

  it('refuses a different pair even in swapped order', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      tokenA: TOKEN_B,
      tokenB: randomContract(),
      to,
      minA: expected.minAmountB,
      minB: expected.minAmountA,
    })
    expect(verify(xdr)).toMatch(/different assets/)
  })

  it('accepts a removal whose minimums cover the reviewed quote', () => {
    const removal = {
      action: 'remove_liquidity' as const,
      network: 'testnet',
      tokenA: TOKEN_A,
      tokenB: TOKEN_B,
      to,
      minAmountA: 248_7500000n,
      minAmountB: 124_3750000n,
      liquidity: 250_0000000n,
    }
    const xdr = liquidityXdr({
      fn: 'remove_liquidity',
      to,
      minA: removal.minAmountA,
      minB: removal.minAmountB,
    })
    expect(verify(xdr, removal)).toBeNull()
  })
})

describe('the liquidity feature flag', () => {
  const FLAG = 'NEXT_PUBLIC_SOROSWAP_LIQUIDITY_ENABLED'
  const MAINNET_FLAG = 'NEXT_PUBLIC_SOROSWAP_LIQUIDITY_MAINNET'

  afterEach(() => {
    delete process.env[FLAG]
    delete process.env[MAINNET_FLAG]
    ;(getSoroswapNetwork as jest.Mock).mockReturnValue('testnet')
  })

  it('is off by default on every network', () => {
    expect(isSoroswapLiquidityEnabled('testnet')).toBe(false)
    expect(isSoroswapLiquidityEnabled('mainnet')).toBe(false)
  })

  it('is enabled on testnet only by the exact string "true"', () => {
    process.env[FLAG] = '1'
    expect(isSoroswapLiquidityEnabled('testnet')).toBe(false)
    process.env[FLAG] = 'true'
    expect(isSoroswapLiquidityEnabled('testnet')).toBe(true)
  })

  it('stays refused on mainnet until the separate mainnet opt-in is set', () => {
    process.env[FLAG] = 'true'
    expect(isSoroswapLiquidityEnabled('mainnet')).toBe(false)
    process.env[MAINNET_FLAG] = 'true'
    expect(isSoroswapLiquidityEnabled('mainnet')).toBe(true)
  })

  it('blocks both builders when the flag is off', async () => {
    expect(
      await buildAddLiquidityXdr({
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        amountA: 1n,
        amountB: 1n,
        to: 'GTEST',
        slippageBps: 50,
      }),
    ).toEqual({ ok: false, reason: SOROSWAP_LIQUIDITY_UNAVAILABLE_MESSAGE })
    expect(
      await buildRemoveLiquidityXdr({
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        liquidity: 1n,
        amountA: 1n,
        amountB: 1n,
        to: 'GTEST',
        slippageBps: 50,
      }),
    ).toEqual({ ok: false, reason: SOROSWAP_LIQUIDITY_UNAVAILABLE_MESSAGE })
    expect(client.addLiquidity).not.toHaveBeenCalled()
    expect(client.removeLiquidity).not.toHaveBeenCalled()
  })

  it('blocks the builders on mainnet with only the master switch on', async () => {
    process.env[FLAG] = 'true'
    ;(getSoroswapNetwork as jest.Mock).mockReturnValue('mainnet')
    expect(
      await buildAddLiquidityXdr({
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        amountA: 1n,
        amountB: 1n,
        to: 'GTEST',
        slippageBps: 50,
      }),
    ).toEqual({ ok: false, reason: SOROSWAP_LIQUIDITY_UNAVAILABLE_MESSAGE })
    expect(client.addLiquidity).not.toHaveBeenCalled()
  })

  it('allows the builders on mainnet when both flags are set', async () => {
    process.env[FLAG] = 'true'
    process.env[MAINNET_FLAG] = 'true'
    ;(getSoroswapNetwork as jest.Mock).mockReturnValue('mainnet')
    client.addLiquidity.mockResolvedValue({ xdr: 'ADD_XDR' })
    expect(
      await buildAddLiquidityXdr({
        tokenA: TOKEN_A,
        tokenB: TOKEN_B,
        amountA: 1n,
        amountB: 1n,
        to: 'GTEST',
        slippageBps: 50,
      }),
    ).toMatchObject({ ok: true })
    expect(client.addLiquidity).toHaveBeenCalledWith(expect.anything(), 'mainnet')
  })
})

describe('positions', () => {
  const account = () => Keypair.random().publicKey()

  it('reports a failed call as a failure, not as holding nothing', async () => {
    client.getUserPositions.mockRejectedValue(new Error('HTTP 502'))
    expect(await getSoroswapPositions(account())).toEqual({
      ok: false,
      reason: POSITIONS_UNAVAILABLE_MESSAGE,
    })
  })

  it('reports a real empty result as an ok, empty list', async () => {
    client.getUserPositions.mockResolvedValue([])
    expect(await getSoroswapPositions(account())).toEqual({ ok: true, positions: [] })
  })

  it('returns the parsed positions when the call succeeds', async () => {
    client.getUserPositions.mockResolvedValue([
      {
        poolInfo: {
          address: POOL_ADDRESS,
          tokenA: { address: TOKEN_A },
          tokenB: { address: TOKEN_B },
          totalSupply: '2000',
        },
        userPosition: '250',
      },
    ])
    const result = await getSoroswapPositions(account())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.positions).toHaveLength(1)
    expect(result.positions[0]).toMatchObject({ poolAddress: POOL_ADDRESS, userLp: 250n })
  })

  it('is a failure when this build has no Soroswap client', async () => {
    ;(getSoroswapClient as jest.Mock).mockReturnValue(null)
    expect(await getSoroswapPositions(account())).toMatchObject({ ok: false })
  })
})

describe('helpers', () => {
  it('parses a position record from either field name', () => {
    const raw = {
      poolInfo: {
        address: POOL_ADDRESS,
        tokenA: { address: TOKEN_A },
        tokenB: { address: TOKEN_B },
        totalSupply: '2000',
      },
      userPosition: '250',
    }
    expect(parseSoroswapPosition(raw)).toMatchObject({
      totalSupply: 2000n,
      userLp: 250n,
    })
  })

  it('converts whole units to stroops and back without float drift', () => {
    expect(parseAmountToStroops('1.2345678')).toBe(12_345678n)
    expect(parseAmountToStroops('0')).toBeNull()
    expect(parseAmountToStroops('1.12345678')).toBeNull()
    expect(formatStroops(12_345678n)).toBe('1.2345678')
    expect(formatStroops(500_0000000n)).toBe('500')
  })

  it('turns a percentage into an LP amount without floating point on the amount', () => {
    expect(lpForPercent(1_000_0000000n, 25)).toBe(250_0000000n)
    expect(lpForPercent(1_000_0000000n, 0)).toBe(0n)
    expect(lpForPercent(1_000_0000000n, 150)).toBe(1_000_0000000n)
  })

  it('returns null when the LP total supply cannot be read', async () => {
    expect(
      await readLpTotalSupply({
        poolAddress: POOL_ADDRESS,
        sourceAddress: 'GTEST',
        rpcUrl: 'not-a-url',
        networkPassphrase: 'Test SDF Network ; September 2015',
      }),
    ).toBeNull()
  })
})

describe('the pinned router', () => {
  const to = Keypair.random().publicKey()
  const expected: LiquidityTransactionExpectation = {
    action: 'add_liquidity',
    network: 'testnet',
    tokenA: TOKEN_A,
    tokenB: TOKEN_B,
    to,
    minAmountA: 995_0000000n,
    minAmountB: 497_5000000n,
    amountA: 1_000_0000000n,
    amountB: 500_0000000n,
  }

  const verify = (xdr: string, expectation: LiquidityTransactionExpectation = expected) =>
    verifyLiquidityTransaction({ xdr, networkPassphrase: Networks.TESTNET, expected: expectation })

  it('pins the official Soroswap router ids for both networks', () => {
    // Public on-chain contract ids, from soroswap/core
    // public/{mainnet,testnet}.contracts.json and
    // api.soroswap.finance/api/<network>/router. Not secrets, and deliberately
    // literal: changing them must be a reviewed change.
    expect(SOROSWAP_ROUTER_IDS).toEqual({
      mainnet: 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH',
      testnet: 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD',
    })
  })

  it('accepts a liquidity call to the pinned testnet router', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to,
      minA: expected.minAmountA,
      minB: expected.minAmountB,
    })
    expect(verify(xdr)).toBeNull()
  })

  it('refuses an add_liquidity call to any other contract', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      contract: randomContract(),
      to,
      minA: expected.minAmountA,
      minB: expected.minAmountB,
    })
    expect(verify(xdr)).toMatch(/not the pinned testnet Soroswap router/)
  })

  it('refuses an unknown network instead of choosing a router', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to,
      minA: expected.minAmountA,
      minB: expected.minAmountB,
    })
    expect(verify(xdr, { ...expected, network: 'futurenet' })).toMatch(/no pinned Soroswap router/)
  })
})

describe('amounts spent are checked against the review', () => {
  const to = Keypair.random().publicKey()
  const addition: LiquidityTransactionExpectation = {
    action: 'add_liquidity',
    network: 'testnet',
    tokenA: TOKEN_A,
    tokenB: TOKEN_B,
    to,
    minAmountA: 995_0000000n,
    minAmountB: 497_5000000n,
    amountA: 1_000_0000000n,
    amountB: 500_0000000n,
  }
  const removal: LiquidityTransactionExpectation = {
    action: 'remove_liquidity',
    network: 'testnet',
    tokenA: TOKEN_A,
    tokenB: TOKEN_B,
    to,
    minAmountA: 248_7500000n,
    minAmountB: 124_3750000n,
    liquidity: 250_0000000n,
  }

  const verify = (xdr: string, expectation: LiquidityTransactionExpectation) =>
    verifyLiquidityTransaction({ xdr, networkPassphrase: Networks.TESTNET, expected: expectation })

  it('refuses a deposit whose first desired amount is above the reviewed amount', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to,
      minA: addition.minAmountA,
      minB: addition.minAmountB,
      amountA: addition.amountA + 1n,
    })
    expect(verify(xdr, addition)).toMatch(/more than the/)
  })

  it('refuses a deposit whose second desired amount is above the reviewed maximum', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to,
      minA: addition.minAmountA,
      minB: addition.minAmountB,
      amountB: addition.amountB + 1n,
    })
    expect(verify(xdr, addition)).toMatch(/more than the/)
  })

  it('accepts a deposit at exactly the reviewed amounts', () => {
    const xdr = liquidityXdr({
      fn: 'add_liquidity',
      to,
      minA: addition.minAmountA,
      minB: addition.minAmountB,
      amountA: addition.amountA,
      amountB: addition.amountB,
    })
    expect(verify(xdr, addition)).toBeNull()
  })

  it('refuses a withdrawal that would burn more LP than reviewed', () => {
    const xdr = liquidityXdr({
      fn: 'remove_liquidity',
      to,
      minA: removal.minAmountA,
      minB: removal.minAmountB,
      liquidity: removal.liquidity + 1n,
    })
    expect(verify(xdr, removal)).toMatch(/would burn/)
  })

  it('accepts a withdrawal that burns exactly the reviewed LP', () => {
    const xdr = liquidityXdr({
      fn: 'remove_liquidity',
      to,
      minA: removal.minAmountA,
      minB: removal.minAmountB,
      liquidity: removal.liquidity,
    })
    expect(verify(xdr, removal)).toBeNull()
  })
})

describe('keeping the XLM reserve', () => {
  it('computes the base reserve from the account and its subentries', () => {
    expect(baseReserveStroops({ subentries: 0 })).toBe(10_000_000n) // 1 XLM
    expect(baseReserveStroops({ subentries: 4 })).toBe(30_000_000n) // 3 XLM
    expect(baseReserveStroops({ subentries: 4, sponsoredByOthers: 2 })).toBe(20_000_000n)
    expect(baseReserveStroops({ subentries: 4, sponsoringOthers: 1 })).toBe(35_000_000n)
  })

  it('subtracts the reserve and the simulated fee from what may be spent', () => {
    const capacity = xlmCapacity({ balance: 100_000_000n, subentries: 3, fee: 12_345n })
    expect(capacity.reserve).toBe(25_000_000n)
    expect(capacity.spendable).toBe(74_987_655n)
  })

  it('never reports a negative spendable balance', () => {
    expect(xlmCapacity({ balance: 1_000_000n, subentries: 0, fee: 100n }).spendable).toBe(0n)
  })

  it('accepts a deposit that leaves the reserve and the fee behind', () => {
    const capacity = xlmCapacity({ balance: 100_000_000n, subentries: 0, fee: 10_000n })
    expect(nativeXlmDepositIssue({ xlmAmount: 89_990_000n, capacity })).toBeNull()
  })

  it('refuses an XLM deposit the fresh amount fits but maxB does not', () => {
    const result = quoteAddLiquidity(pool(), 100_0000000n, 50, 0n, null)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 51.1 XLM leaves 50.1 spendable: enough for the fresh 50 XLM quote, not
    // for the 50.25 maxB.
    const capacity = xlmCapacity({ balance: 51_1000000n, subentries: 0, fee: 0n })
    expect(nativeXlmDepositIssue({ xlmAmount: result.quote.amountB, capacity })).toBeNull()
    expect(nativeXlmDepositIssue({ xlmAmount: result.quote.maxB, capacity })).toMatch(
      /cannot take the whole XLM balance/,
    )
  })

  it('refuses a deposit that would take the whole XLM balance', () => {
    const capacity = xlmCapacity({ balance: 100_000_000n, subentries: 0, fee: 10_000n })
    expect(nativeXlmDepositIssue({ xlmAmount: 100_000_000n, capacity })).toBe(
      'This deposit would put 10 XLM into the pool, but the account must keep 1 XLM in base '
        + 'reserves plus 0.001 XLM for the network fee, leaving at most 8.999 XLM for the pool. '
        + 'Lower the amount — a deposit cannot take the whole XLM balance.',
    )
  })
})

describe('the network fee shown on review', () => {
  it('shows the simulated inclusion plus resource fee, not a constant', () => {
    expect(
      formatNetworkFee({
        inclusionFeeStroops: 100n,
        minResourceFeeStroops: 2_345n,
        totalStroops: 2_445n,
      }),
    ).toBe('0.0002445 XLM')
  })

  it('says the fee is unavailable when the simulation did not answer', () => {
    expect(formatNetworkFee(null)).toBe(FEE_UNAVAILABLE_SENTENCE)
    expect(FEE_UNAVAILABLE_SENTENCE).toMatch(/could not be simulated/)
  })

  it('returns no estimate when the transaction cannot be simulated', async () => {
    expect(
      await simulateLiquidityFee({
        xdr: 'not-an-xdr',
        networkPassphrase: Networks.TESTNET,
        rpcUrl: 'not-a-url',
      }),
    ).toBeNull()
  })
})
