// Copied from frontend/wallet/lib/depositsKept.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { localStorage } from './onPhone'
/**
 * Where deposit addresses, and the deposits that were seen, are kept on this
 * device: one text each for every network and wallet. When the browser's storage
 * is full or blocked, a text lasts as long as the page does.
 */
import { getNetworkName } from './network'

/** 'addresses': the list (lib/depositAddresses.ts). 'seen': what came in (lib/muxedDeposits.ts). */
export type Kept = 'addresses' | 'seen'

const prefix = () => `veil_deposits:${getNetworkName()}:`
const keyOf = (what: Kept, wallet: string) => `${prefix()}${what}:${wallet}`

const inMemory = new Map<string, string>()

/** What is kept, or null. Never throws. */
export function readKept(what: Kept, wallet: string): string | null {
  const key = keyOf(what, wallet)
  const held = inMemory.get(key)
  if (held !== undefined) return held
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Keeps `text` in the place of what was there. False when only this page has it, because the browser did not let it be written. */
export function keep(what: Kept, wallet: string, text: string): boolean {
  const key = keyOf(what, wallet)
  try {
    localStorage.setItem(key, text)
    inMemory.delete(key)
    return true
  } catch {
    inMemory.set(key, text)
    return false
  }
}

/** Puts a text that cannot be read, a newer Veil's or a damaged one, beside its place, so that it is not written over. */
export function putAside(what: Kept, wallet: string): void {
  try {
    const key = keyOf(what, wallet)
    const text = localStorage.getItem(key)
    if (text !== null) localStorage.setItem(`${key}:unread`, text)
  } catch {
    // Blocked storage is not written over either.
  }
}

/** Forgets all of it for this network's wallets, when one is removed from this browser. */
export function forgetDeposits(): void {
  for (const key of [...inMemory.keys()]) if (key.startsWith(prefix())) inMemory.delete(key)
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix())) localStorage.removeItem(key)
  } catch {
    // Blocked storage holds nothing to forget.
  }
}
