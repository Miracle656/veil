// Copied from frontend/wallet/lib/depositsOpen.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { localStorage, window } from './onPhone'
/**
 * Whether deposit addresses (/receive/addresses, /pay and Send) work on mainnet.
 * They are closed to the public there, and the owner decides when that changes.
 * Until then they work on mainnet only in a browser that asked to try them, which
 * is kept in that browser and in no link: a pay link cannot open them for anybody.
 *
 * With no imports, so a page the server renders can say it too. The server knows
 * of no trial. lib/depositAddresses.ts (depositsAreOpen) is what everything asks.
 */
export const DEPOSITS_ON_MAINNET: boolean = false

/**
 * Whether addresses on a wallet's own contract (W…) work on mainnet too, for
 * whoever deposit addresses work for there. They do not: on mainnet every address
 * is on the spending account (M…), which more wallets can pay and whose money can
 * be used at once. The code for them is kept, and tested, behind this one line.
 */
export const CONTRACT_ADDRESSES_ON_MAINNET: boolean = false

/** Kept in a browser that asked to try it. */
const TRY_KEY = 'veil_deposits_try'
const listeners = new Set<() => void>()

/** Whether this browser asked to try them on mainnet. */
export function depositsTriedHere(): boolean {
  try {
    return localStorage.getItem(TRY_KEY) === 'mainnet'
  } catch {
    // On the server, or with blocked storage: it stays closed.
    return false
  }
}

function keepTry(on: boolean): void {
  try {
    if (on) localStorage.setItem(TRY_KEY, 'mainnet')
    else localStorage.removeItem(TRY_KEY)
  } catch {
    // Blocked storage keeps nothing: it stays closed.
  }
  for (const listener of listeners) listener()
}

/** Ends the trial in this browser. The addresses that were made stay on its list. */
export const stopDepositsTry = (): void => keepTry(false)

/** Reads the owner's page's query: "try=mainnet" begins the trial in this browser, and "try=off" ends it. True when it said either. */
export function readDepositsTry(search: string): boolean {
  const said = new URLSearchParams(search).getAll('try')
  if (said.length !== 1 || (said[0] !== 'mainnet' && said[0] !== 'off')) return false
  keepTry(said[0] === 'mainnet')
  return true
}

/** Calls `changed` when the trial begins or ends, here or in another tab. */
export function onDepositsTry(changed: () => void): () => void {
  const elsewhere = (event: StorageEvent) => { if (event.key === TRY_KEY || event.key === null) changed() }
  listeners.add(changed)
  window.addEventListener('storage', elsewhere)
  return () => {
    listeners.delete(changed)
    window.removeEventListener('storage', elsewhere)
  }
}
