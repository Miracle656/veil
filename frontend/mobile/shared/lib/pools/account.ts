// Copied from frontend/wallet/lib/pools/account.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * What the spending account has, as the pools screen (`/pools`) needs it: what
 * it can spend of each token, the lines it already has, and its pool shares.
 */
import { Horizon } from '@stellar/stellar-sdk'

import { isHorizonBusy, isHorizonNotFound } from '../horizonError'
import { parseLpShares, type HorizonBalanceEntry } from '../lpPositions'
import type { VeilNetwork } from '../network'
import { within } from '../timeLimit'
import { balanceUnits, freeXlm, type HorizonAccount } from '../yield/spending'
import { TRY_AGAIN_MS } from './list'

export interface PoolAccount {
  /** XLM above what the network keeps locked, in stroops. */
  xlm: bigint
  /** What it can spend of each other token it has a line for, by "CODE:ISSUER". */
  tokens: Readonly<Record<string, bigint>>
  /** The pools it has a line for, with shares in them or not. */
  lines: readonly string[]
  /** Its shares, by pool, where it has any. */
  shares: Readonly<Record<string, bigint>>
}

/** A spending account nothing was ever sent to. */
export const EMPTY_ACCOUNT: PoolAccount = { xlm: 0n, tokens: {}, lines: [], shares: {} }

/** What Horizon's answer for an account says. */
export function poolAccountOf(account: HorizonAccount): PoolAccount {
  const balances = (account.balances ?? []) as (HorizonBalanceEntry & { selling_liabilities?: string })[]
  const tokens: Record<string, bigint> = {}
  for (const line of balances) {
    if (!line.asset_code || !line.asset_issuer) continue
    // What is promised to an open offer cannot be put into a pool as well.
    const free = balanceUnits(line.balance) - balanceUnits(line.selling_liabilities)
    tokens[`${line.asset_code}:${line.asset_issuer}`] = free > 0n ? free : 0n
  }
  return {
    xlm: freeXlm(account),
    tokens,
    lines: balances.flatMap((line) => (line.liquidity_pool_id ? [line.liquidity_pool_id] : [])),
    shares: Object.fromEntries(parseLpShares(balances).map(({ poolId, shares }) => [poolId, balanceUnits(shares)])),
  }
}

/** How long Horizon has to answer for an account, as it has for a pool. */
const ACCOUNT_WAIT_MS = 8_000

/** Horizon's record of `address`. Throws when there is none, or no answer in time. */
export async function loadAccountInTime(horizon: Horizon.Server, address: string): Promise<Horizon.AccountResponse> {
  const account = await within(horizon.loadAccount(address), ACCOUNT_WAIT_MS)
  if (!account) throw new Error('The network did not answer for this account.')
  return account
}

/** What `address` has now. Throws when Horizon does not answer, asked twice, or says it is asked too often. */
export async function readPoolAccount(address: string, net: VeilNetwork): Promise<PoolAccount> {
  const ask = async (): Promise<PoolAccount> => {
    try {
      return poolAccountOf((await loadAccountInTime(new Horizon.Server(net.horizonUrl), address)) as unknown as HorizonAccount)
    } catch (err) {
      if (isHorizonNotFound(err)) return EMPTY_ACCOUNT
      throw err
    }
  }
  return ask().catch(async (err: unknown) => {
    if (isHorizonBusy(err)) throw err
    await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS))
    return ask()
  })
}
