// Copied from frontend/wallet/lib/yield/open.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { localStorage } from '../onPhone'
/**
 * Whether money can be put in, or moved, through the yield screen (`/yield`).
 *
 * Testnet is open. Mainnet is closed while MAINNET_OPEN_TO_ALL
 * (lib/yield/openToAll.ts) is false, except in a browser that visited
 * /yield?try=mainnet, which keeps it open there. While that line is true mainnet
 * is open to everyone, and that visit changes nothing.
 * Taking money out never asks this file: neither the switch nor the limits
 * apply to it.
 */
import { getNetworkName, type VeilNetworkName } from '../network'
import { MAINNET_OPEN_TO_ALL } from './openToAll'

/** Kept in a browser that asked to try it. */
const TRY_KEY = 'veil_yield_try'

/** Reads the page's query, "?try=mainnet", and keeps the choice in this browser. True when it asked for it. */
export function rememberTry(search: string): boolean {
  if (new URLSearchParams(search).get('try') !== 'mainnet') return false
  try {
    localStorage.setItem(TRY_KEY, 'mainnet')
  } catch {
    // Blocked storage keeps nothing: it stays closed.
  }
  return true
}

function triedHere(): boolean {
  try {
    return localStorage.getItem(TRY_KEY) === 'mainnet'
  } catch {
    return false
  }
}

/** Whether money can be put in and moved on `network`, in this browser. */
export function yieldIsOpen(network: VeilNetworkName = getNetworkName(), toAll: boolean = MAINNET_OPEN_TO_ALL): boolean {
  return network !== 'mainnet' || toAll || triedHere()
}

/** One USDC, in its smallest units. */
const ONE = 10_000_000n

export interface DepositLimits {
  least: bigint
  most: bigint
}

/** The least and the most of one deposit, in USDC's smallest units, while it is new on mainnet; null on testnet. */
export const depositLimits = (network: VeilNetworkName = getNetworkName()): DepositLimits | null =>
  network === 'mainnet' ? { least: ONE, most: 100n * ONE } : null

/** Why a deposit of `amount` is outside the limits, or null when it is not. */
export function limitRefusal(amount: bigint, network: VeilNetworkName = getNetworkName()): string | null {
  const limits = depositLimits(network)
  if (!limits || (amount >= limits.least && amount <= limits.most)) return null
  return `While Yield is new on mainnet, a deposit is ${limits.least / ONE} to ${limits.most / ONE} USDC.`
}
