// Copied from frontend/wallet/lib/blendDeposits.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { window } from './onPhone'
/**
 * What an account put into each Blend supply position, kept on this device, so
 * the interest a position earned is its value now less that amount.
 *
 * A pool knows a position's bTokens and its own rate, and the rate is the
 * pool's growth since it opened, not the account's: bTokens × (rate − 1) is not
 * the interest an account earned. Nothing on chain says what went in, short of
 * reading every event since the first deposit, so the wallet keeps the sum of
 * the deposits it sent. A position it did not see begin, made on another device
 * or before this record existed, has no amount, and shows no interest.
 */
import { getNetworkName } from './network'

/** The position held more than this device put in, so what went in is not known. */
const UNKNOWN = 'unknown'

/** One record per network, so a reset of one network leaves the other's. */
const storeKey = () => `veil_blend_deposits:${getNetworkName()}`
const positionKey = (account: string, poolId: string, asset: string) => `${account} ${poolId} ${asset}`

type Deposits = Record<string, string>

function read(): Deposits {
  try {
    const raw = window.localStorage.getItem(storeKey())
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Deposits) : {}
  } catch {
    return {}
  }
}

function write(deposits: Deposits): void {
  try {
    window.localStorage.setItem(storeKey(), JSON.stringify(deposits))
  } catch {
    // Full or blocked storage: the interest is then not shown, never a wrong one.
  }
}

/**
 * Records a deposit the wallet sent, in the asset's smallest units. `before` is
 * what the position was worth just before it: a position that already held
 * something this device did not record stays unknown, and an empty one starts
 * again.
 */
export function recordDeposit(account: string, poolId: string, asset: string, amount: bigint, before: bigint): void {
  const deposits = read()
  const key = positionKey(account, poolId, asset)
  const known = deposits[key]
  if (known === undefined || (known === UNKNOWN && before <= 0n)) deposits[key] = before > 0n ? UNKNOWN : amount.toString()
  else if (known !== UNKNOWN) deposits[key] = (BigInt(known) + amount).toString()
  write(deposits)
}

/**
 * Records that `amount` of a position came out and the rest stayed, so its
 * interest is still its value less what went in and has not come out. Once
 * more has come out than went in, what is left is all interest and the amount
 * is not known any more.
 */
export function recordWithdrawn(account: string, poolId: string, asset: string, amount: bigint): void {
  const deposits = read()
  const key = positionKey(account, poolId, asset)
  const known = depositedInto(account, poolId, asset)
  if (known === null) return
  deposits[key] = known > amount ? (known - amount).toString() : UNKNOWN
  write(deposits)
}

/**
 * Marks what went into a position as not known, just before a transaction that
 * changes it is sent. Until the network confirms that one, neither the amount
 * before it nor the amount after it is sure, and a deposit that landed unseen
 * would be shown as interest. Gives back a function that restores the record,
 * for when the transaction is known to have gone through, or not to have.
 */
export function doubtRecord(account: string, poolId: string, asset: string): () => void {
  const key = positionKey(account, poolId, asset)
  const known = read()[key]
  write({ ...read(), [key]: UNKNOWN })
  return () => {
    const deposits = read()
    if (known === undefined) delete deposits[key]
    else deposits[key] = known
    write(deposits)
  }
}

/** Forgets a position the wallet withdrew in full. */
export function recordWithdrawnAll(account: string, poolId: string, asset: string): void {
  const deposits = read()
  delete deposits[positionKey(account, poolId, asset)]
  write(deposits)
}

/** What the account put into the position, in the asset's smallest units, or null when this device does not know. */
export function depositedInto(account: string, poolId: string, asset: string): bigint | null {
  const known = read()[positionKey(account, poolId, asset)]
  if (known === undefined || known === UNKNOWN) return null
  try {
    return BigInt(known)
  } catch {
    return null
  }
}

/**
 * The interest a position earned: its value less what went in, or null when
 * what went in is not known. A position worth less than went in, after a
 * withdrawal made elsewhere, shows none rather than a loss it may not have had.
 */
export function interestEarned(value: bigint, deposited: bigint | null): bigint | null {
  if (deposited === null) return null
  return value > deposited ? value - deposited : 0n
}

/** Forgets this network's records, when its wallet is removed from this browser. */
export function forgetBlendDeposits(): void {
  try {
    window.localStorage.removeItem(storeKey())
  } catch {
    // Blocked storage holds nothing to forget.
  }
}
