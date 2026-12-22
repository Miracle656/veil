/** What the mainnet yield screen offers: how much one move takes, what it is worth in a year, and what stops a deposit. */
import { TextDecoder, TextEncoder } from 'util'
Object.assign(globalThis, { TextDecoder, TextEncoder })

import { depositProblem, inAYear, oneMove } from '../yield/lend'

const USDC = 10_000_000n
const limits = { least: USDC, most: 100n * USDC }

describe('how much one move takes out of the older pool', () => {
  it('takes all of it, interest included, when that is within one deposit', () => {
    expect(oneMove(25n * USDC, 1_000n * USDC, limits)).toEqual({ amount: 25n * USDC, all: true })
    expect(oneMove(100n * USDC, 1_000n * USDC, limits)).toEqual({ amount: 100n * USDC, all: true })
  })

  it('takes the most one deposit may be when there is more', () => {
    expect(oneMove(250n * USDC, 1_000n * USDC, limits)).toEqual({ amount: 100n * USDC, all: false })
  })

  it('never leaves so little behind that it could not be moved after', () => {
    // 100 of 100.4 would leave 0.4, under the least a deposit may be.
    expect(oneMove(1_004_000_000n, 1_000n * USDC, limits)).toEqual({ amount: 994_000_000n, all: false })
  })

  it('takes no more than the pool has free, and says it is not all', () => {
    const move = oneMove(25n * USDC, 10n * USDC, limits)
    expect(move?.all).toBe(false)
    expect(move!.amount).toBeLessThanOrEqual(10n * USDC)
    expect(move!.amount).toBeGreaterThan(9n * USDC)
  })

  it('offers no move of nothing, of less than a deposit may be, or out of a pool with nothing free', () => {
    expect(oneMove(0n, 1_000n * USDC, limits)).toBeNull()
    expect(oneMove(9_999_999n, 1_000n * USDC, limits)).toBeNull()
    expect(oneMove(25n * USDC, 0n, limits)).toBeNull()
  })
})

describe('what an amount earns in a year at a rate', () => {
  it('is the amount at that rate, rounded down', () => {
    expect(inAYear(100n * USDC, 0.0511)).toBe(51_100_000n)
    expect(inAYear(1n, 0.0511)).toBe(0n)
  })

  it('is nothing at a rate of nothing, or one that is not a number', () => {
    expect(inAYear(100n * USDC, 0)).toBe(0n)
    expect(inAYear(100n * USDC, Number.NaN)).toBe(0n)
    expect(inAYear(100n * USDC, -0.01)).toBe(0n)
  })
})

describe('what stops a deposit', () => {
  const problem = (typed: string, usdc: bigint | undefined = 500n * USDC) => depositProblem(typed, usdc, limits)

  it('is nothing for 1 to 100 USDC the account holds', () => {
    for (const typed of ['1', '100', '2.5']) expect(problem(typed)).toBeNull()
    expect(problem('')).toBeNull()
  })

  it('is an amount outside the limits', () => {
    for (const typed of ['0.9999999', '100.0000001', '400']) {
      expect(problem(typed)).toBe('A deposit is 1 to 100 USDC while Yield is new.')
    }
  })

  it('is more than the account holds', () => {
    expect(problem('50', 20n * USDC)).toBe('Your spending account holds 20 USDC.')
  })

  it('is not made up when what the account holds is not known', () => {
    expect(depositProblem('50', undefined, limits)).toBeNull()
  })

  it('is something that is not an amount', () => {
    for (const typed of ['abc', '-5', '1.12345678', '0']) expect(problem(typed)).toBe('Enter an amount, with up to 7 decimals.')
  })
})
