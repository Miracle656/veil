/**
 * @jest-environment node
 *
 * Withdrawing a whole Blend supply position.
 */
// The SDK ships as ES modules, which this test runner does not load; the
// numbers are the pool contract's own (`RequestType` in pool/src/pool/actions.rs).
jest.mock('@blend-capital/blend-sdk', () => ({
  PoolV1: {},
  PoolV2: {},
  PoolContractV1: class {},
  PoolContractV2: class {},
  RequestType: { Supply: 0, Withdraw: 1 },
}))
jest.mock('@/lib/network', () => ({
  getNetwork: () => ({ name: 'testnet', rpcUrl: 'https://rpc.invalid', networkPassphrase: 'x' }),
}))

import { withdrawAllRequest } from '../blend'

/**
 * Blend's `apply_withdraw` (pool/src/pool/actions.rs, the same in v1 and v2):
 * the amount is in the asset's units; asked for more than the position holds,
 * the pool burns all of its bTokens and pays out all they are worth.
 */
const SCALAR = 10n ** 12n
function applyWithdraw(bTokens: bigint, bRate: bigint, amount: bigint): { left: bigint; out: bigint } {
  const toBurn = (amount * SCALAR + bRate - 1n) / bRate
  return toBurn > bTokens ? { left: 0n, out: (bTokens * bRate) / SCALAR } : { left: bTokens - toBurn, out: amount }
}

// Rates read from Blend's testnet pools on 18 December 2026: a new reserve, USDC and XLM.
const RATES = [SCALAR, 1_079_735_580_287n, 3_366_142_952_712n]

describe('withdrawing a whole Blend position', () => {
  it('is a withdraw request for twice what the position is worth, in the asset’s units', () => {
    expect(withdrawAllRequest('CASSET', 107_973_558n)).toEqual({
      request_type: 1, // withdraw
      address: 'CASSET',
      amount: 215_947_116n,
    })
  })

  it.each(RATES)('empties the position and pays out all of it, at a rate of %p', (bRate) => {
    const bTokens = 100_000_000n
    const value = (bTokens * bRate) / SCALAR
    expect(applyWithdraw(bTokens, bRate, withdrawAllRequest('CASSET', value).amount)).toEqual({ left: 0n, out: value })
  })

  it('still empties it after interest the position earns before the transaction lands', () => {
    const bTokens = 100_000_000n
    const value = (bTokens * RATES[1]) / SCALAR
    const later = RATES[1] + RATES[1] / 100n
    expect(applyWithdraw(bTokens, later, withdrawAllRequest('CASSET', value).amount).left).toBe(0n)
  })

  it('differs from sending the bTokens as the amount, which left part of the deposit behind', () => {
    const bTokens = 100_000_000n
    // At USDC's rate of 1.0797, 7.4% of the position stayed in the pool.
    expect(applyWithdraw(bTokens, RATES[1], bTokens).left).toBe(7_384_732n)
  })
})
