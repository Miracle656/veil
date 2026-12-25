// Copied from frontend/wallet/lib/yield/lend.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What the yield screen offers on mainnet (components/yield/LendScreen.tsx),
 * worked out from what was read: how much one move takes, what an amount earns
 * in a year, and what stops a deposit. lib/yield/move.ts checks all of it again
 * before anything is sent.
 */
import { takeOutPlan, type TakeOutPlan } from './free'
import type { DepositLimits } from './open'
import { XLM_TO_HOLD_USDC } from './ready'
import type { SpendingFunds } from './spending'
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

/** Whether a move of all of `held`, or of one deposit's most, is cut short by what the pool has free. */
export const cutByFree = (held: bigint, free: bigint, limits: DepositLimits): boolean =>
  free < (held > limits.most ? limits.most : held)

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

// ── What a person is told of the pool before the button ────────────────────

/** What the words below need of a pool: how much is lent out, what is free, and its largest lender's share when read. */
export interface PoolFacts {
  /** 0.8618 is 86.18%. */
  lentOut: number
  /** In USDC's smallest units. */
  free: bigint
  topLender?: number | null
}

const wholePercent = (share: number) => `${Math.floor(share * 100 + 1e-6)}%`
const inWords = new Intl.NumberFormat('en-US', { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 })

/**
 * What large lenders mean for getting money back out of the pool `of`: when one
 * holds half of it or more, that and its share. When its share could not be
 * read, or is less, large lenders are named without a figure.
 */
export function largeLenderWords(pool: PoolFacts | null | undefined, of = 'this pool'): string {
  const share = pool?.topLender
  return share !== null && share !== undefined && share >= 0.5
    ? `One lender holds ${wholePercent(share)} of ${of}. If it takes its money out, others may have to wait for borrowers to pay back.`
    : `If nearly all of ${of} is lent out, or large lenders leave, you may have to wait to take yours back.`
}

/** How soon money can come back out, from what the pool has lent out and free now, and from its large lenders. */
export function gettingItBack(pool: PoolFacts | null | undefined): string[] {
  if (!pool) return [largeLenderWords(pool)]
  const now = `${wholePercent(pool.lentOut)} of the pool is lent out, and ${inWords.format(Number(pool.free) / 1e7)} USDC is free to take out now.`
  const large = largeLenderWords(pool)
  // The general sentence says both things itself.
  return large.startsWith('One') ? [`${now} If nearly all of it is lent out, you may have to wait to take yours back.`, large] : [now, large]
}

// ── What it costs ──────────────────────────────────────────────────────────

/** What one transaction cost at most on 22 December 2026, rounded up: 0.07 XLM. Said until one is simulated. */
const USUAL_FEE = 700_000n

/** XLM in stroops, to 4 decimals, rounded up, so no fee is said to be less than it is. */
const xlmUp = (stroops: bigint) => formatUnits(((stroops + 999n) / 1_000n) * 1_000n)
/** The same, rounded down, for what an account has. */
const xlmDown = (stroops: bigint) => formatUnits((stroops / 1_000n) * 1_000n)

/** "up to 0.0626 XLM" from the simulation, or "about 0.07 XLM" without one, for `count` transactions. */
export const feeWords = (fee: bigint | undefined, count = 1n): string =>
  fee === undefined ? `about ${xlmUp(USUAL_FEE * count)} XLM` : `up to ${xlmUp(fee * count)} XLM`

/** What the XLM has to pay for: one fee now, and those after it. */
const NEEDS = {
  put: { fees: 2n, why: 'the fee now, and one to take it out again' },
  move: { fees: 3n, why: 'a fee for each of the two transactions, and one to take it out again' },
} as const

/** What putting in, or moving, needs in XLM, and whether the account is known to have less. */
export function xlmNeeded(action: 'put' | 'move', fee: bigint | undefined, funds: SpendingFunds | null | undefined): { words: string; short: boolean } {
  const { fees, why } = NEEDS[action]
  const needed = (fee ?? USUAL_FEE) * fees
  const has = funds === null ? 0n : funds?.xlm
  const short = has !== undefined && has < needed
  return {
    words:
      `You need ${fee === undefined ? 'about ' : ''}${xlmUp(needed)} XLM free: ${why}.` +
      (short ? ` Your spending account has ${xlmDown(has)}.` : ''),
    short,
  }
}

/**
 * What taking money out does and costs, before its button. It is never a
 * reason to stop: lib/yield/move.ts looks again, and says what is missing.
 */
export function withdrawalWords(funds: SpendingFunds | null | undefined, fee: bigint | undefined): string[] {
  const opensLine = funds !== undefined && funds !== null && !funds.canHold
  const needs = opensLine ? XLM_TO_HOLD_USDC : (fee ?? USUAL_FEE)
  const has = funds === null ? 0n : funds?.xlm
  return [
    opensLine
      ? 'Two transactions, approved with your passkey once: the first lets your spending account hold USDC, which locks 0.5 XLM, and the second takes the money out.'
      : 'One transaction, approved with your passkey.',
    ...(has !== undefined && has < needs
      ? [`You need about ${xlmUp(needs)} XLM free for this, and your spending account has ${xlmDown(has)}. Send it some XLM first.`]
      : []),
  ]
}
