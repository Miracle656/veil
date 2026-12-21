/**
 * What Home last knew about the wallet.
 *
 * Home opens with these numbers and reads new ones behind them
 * (lib/homeRefresh.ts), so coming back to it never starts from nothing. They
 * are kept per network and wallet address, in memory and in localStorage, until
 * the wallet is removed from this browser.
 *
 * Only what anyone can look up on the ledger is kept: balances, prices and
 * payments. The private balance is never written here.
 */

import type { TxRecord } from '@/components/TxDetailSheet'
import type { BlendPosition } from './blend'
import type { HorizonBalanceEntry, PoolLookupEntry } from './lpPositions'
import { getNetworkName, namespacedStorageAdapter } from './network'
import type { AccountReserveBreakdown } from './reserves'
import type { WalletAsset } from './walletTypes'

/** A price, or null when none came back, with the moment it was asked for. */
export type Quote = { price: number | null; at: number }

/** Every part is null until it has been read once. */
export type Home = {
  /** The G… spending account the spending parts were read from. */
  spending: string | null
  spendingXlm: number | null
  spendingAssets: WalletAsset[] | null
  reserve: AccountReserveBreakdown | null
  /** Pool shares the spending account holds, and the pools they belong to. */
  poolShares: HorizonBalanceEntry[]
  pools: Record<string, PoolLookupEntry>
  /** What the C… wallet contract holds itself. */
  contractXlm: number | null
  contractAssets: WalletAsset[] | null
  lending: BlendPosition[] | null
  activity: TxRecord[] | null
  /** By asset key, "XLM" or "CODE:ISSUER". An asset without one has not been asked about. */
  quotes: Record<string, Quote>
  /** When the balances were last read in full. 0 before the first time. */
  balancesAt: number
}

export const EMPTY_HOME: Home = {
  spending: null,
  spendingXlm: null,
  spendingAssets: null,
  reserve: null,
  poolShares: [],
  pools: {},
  contractXlm: null,
  contractAssets: null,
  lending: null,
  activity: null,
  quotes: {},
  balancesAt: 0,
}

/** Raise this when the shape above changes: what an older version saved is then ignored. */
const VERSION = 1

const listeners = new Set<() => void>()
let open: { key: string; home: Home } | null = null

const prefix = () => `veil_home:${getNetworkName()}:`

function stored(key: string): Home | null {
  try {
    const { version, home } = JSON.parse(window.localStorage.getItem(key) ?? '{}') as { version?: number; home?: Home }
    return version === VERSION && home ? home : null
  } catch {
    // Blocked storage, or something that is not ours: start from nothing.
    return null
  }
}

/** The wallet's snapshot. Storage is read once; after that it comes from memory, the same object until it changes. */
export function homeOf(wallet: string): Home {
  const key = prefix() + wallet
  if (open?.key !== key) open = { key, home: stored(key) ?? EMPTY_HOME }
  return open.home
}

/**
 * Replace some parts of the open snapshot and tell whoever shows it.
 *
 * A read can finish after another wallet was opened, and is dropped then. It can
 * also finish after the wallet was removed, here or in another tab: this
 * browser keeps numbers only for a wallet it still has.
 */
export function updateHome(wallet: string, parts: Partial<Home>): void {
  const key = prefix() + wallet
  if (open?.key !== key) return
  open = { key, home: { ...open.home, ...parts } }
  try {
    if (namespacedStorageAdapter.getItem('invisible_wallet_address') === wallet) {
      window.localStorage.setItem(key, JSON.stringify({ version: VERSION, home: open.home }))
    }
  } catch {
    // Full or blocked storage. Memory still holds it for this visit.
  }
  for (const listener of listeners) listener()
}

/**
 * An asset has left the wallet contract for the spending account. Home shows
 * it gone at once: were the next read of the contract to fail, the money would
 * otherwise be counted in both places.
 */
export function forgetMoved(wallet: string, asset: { code: string; issuer: string }): void {
  const held = homeOf(wallet).contractAssets
  if (held) updateHome(wallet, { contractAssets: held.filter((a) => a.code !== asset.code || a.issuer !== asset.issuer) })
}

export function subscribeHome(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Forget the wallets of this network, when one is removed from this browser. */
export function forgetHome(): void {
  open = null
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(prefix())) window.localStorage.removeItem(key)
    }
  } catch {
    // Blocked storage holds nothing to forget.
  }
  for (const listener of listeners) listener()
}
