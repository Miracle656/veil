/**
 * @jest-environment node
 *
 * What a Blend pool can pay out now, by the pool contract's own rule, and what
 * of a position can therefore be taken out.
 */
import { payableFrom, takeOutPlan } from '../yield/free'

const SCALAR_7 = 10_000_000n
/** Blend's `utilization`, rounded up, and `require_utilization_below_100` (pool/src/pool/reserve.rs). */
const allows = (supplied: bigint, borrowed: bigint, out: bigint): boolean => {
  const left = supplied - out
  if (borrowed === 0n) return out <= supplied
  if (left <= 0n) return false
  return (borrowed * SCALAR_7 + left - 1n) / left < SCALAR_7
}

describe('what a pool can pay out now', () => {
  // Fixed v2.1's USDC on 22 December 2026, at 86.18% lent out, and Fixed V2's.
  it.each([
    [137_203_286_000_000n, 118_245_000_000_000n],
    [98_026_538_000_000n, 211_746_000_000n],
    [100n * SCALAR_7, 99n * SCALAR_7],
  ])('is the most its contract allows: of %p supplied with %p lent out', (supplied, borrowed) => {
    const most = payableFrom(supplied, borrowed)
    expect(allows(supplied, borrowed, most)).toBe(true)
    expect(allows(supplied, borrowed, most + 1n)).toBe(false)
    // Not simply what is not lent out: the pool must stay under 100%.
    expect(allows(supplied, borrowed, supplied - borrowed)).toBe(false)
  })

  it('is all of it when nothing is lent, and nothing when all of it is', () => {
    expect(payableFrom(50n, 0n)).toBe(50n)
    expect(payableFrom(50n, 50n)).toBe(0n)
    expect(payableFrom(50n, 60n)).toBe(0n)
    expect(payableFrom(0n, 0n)).toBe(0n)
  })
})

describe('what of a position can be taken out', () => {
  it('is all of it while the pool has that much free', () => {
    expect(takeOutPlan(5n * SCALAR_7, 6n * SCALAR_7)).toEqual({ amount: 5n * SCALAR_7, all: true })
    expect(takeOutPlan(5n * SCALAR_7, 5n * SCALAR_7)).toEqual({ amount: 5n * SCALAR_7, all: true })
  })

  it('is what there is, less a thousandth for what others take meanwhile, when the pool has less', () => {
    expect(takeOutPlan(5_000n * SCALAR_7, 1_000n * SCALAR_7)).toEqual({ amount: 999n * SCALAR_7, all: false })
    expect(takeOutPlan(5n, 0n)).toEqual({ amount: 0n, all: false })
  })
})
