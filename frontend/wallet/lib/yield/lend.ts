/**
 * What the yield screen offers on mainnet (components/yield/LendScreen.tsx),
 * worked out from what was read: how much one move takes, what an amount earns
 * in a year, and what stops a deposit. lib/yield/move.ts checks all of it again
 * before anything is sent.
 */
import { takeOutPlan, type TakeOutPlan } from './free'
import type { DepositLimits } from './open'
import { formatUnits, parseUnits } from './units'

/**
 * What one move takes of `held` in a pool with `free` to pay: all of it when
 * that is within one deposit, else the most a deposit may be, less when that
 * would leave behind too little to move after. Null when there is no move to
 * make: nothing there, or less than a deposit may be.
 */
export function oneMove(held: bigint, free: bigint, limits: DepositLimits): TakeOutPlan | null {
  let wanted = held
  if (held > limits.most) {
    const left = held - limits.most
    wanted = left < limits.least ? held - limits.least : limits.most
  }
  const plan = takeOutPlan(wanted, free)
  if (plan.amount < limits.least) return null
  return { amount: plan.amount, all: plan.all && wanted === held }
}

/** What `amount` earns in a year at `rate` (0.0511 is 5.11%), in the asset's smallest units, rounded down. */
export function inAYear(amount: bigint, rate: number): bigint {
  if (!Number.isFinite(rate) || rate <= 0) return 0n
  return (amount * BigInt(Math.round(rate * 1e9))) / 1_000_000_000n
}

/** Why the amount typed cannot be put in, or null: nothing typed yet, or nothing known against it. */
export function depositProblem(typed: string, usdc: bigint | undefined, limits: DepositLimits): string | null {
  if (typed.trim() === '') return null
  const amount = parseUnits(typed)
  if (amount === null) return 'Enter an amount, with up to 7 decimals.'
  if (amount < limits.least || amount > limits.most) {
    return `A deposit is ${formatUnits(limits.least)} to ${formatUnits(limits.most)} USDC while Yield is new.`
  }
  if (usdc !== undefined && amount > usdc) return `Your spending account holds ${formatUnits(usdc)} USDC.`
  return null
}
